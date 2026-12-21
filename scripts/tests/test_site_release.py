"""Safety contracts for the site-only release controller."""

import importlib.util
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("site_release", Path(__file__).resolve().parents[1] / "release/site-release.py")
site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)


class SiteReleaseTests(unittest.TestCase):
    def test_compose_start_has_no_db_or_orphan_reconciliation(self):
        with patch.object(site.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            site.compose_service("write_project-api-blue-test", "write_project-backend:test",
                                 "768m", [], env={"A": "$value"})
        args = run.call_args.args[0]
        self.assertEqual(args[args.index("-p")+1], "write_project")
        self.assertIn("--no-deps", args)
        self.assertIn("--no-recreate", args)
        self.assertNotIn("--remove-orphans", args)
        self.assertEqual(run.call_args.kwargs["env"]["COMPOSE_REMOVE_ORPHANS"], "false")
        spec = site.json.loads(run.call_args.kwargs["input"])
        self.assertEqual(list(spec["services"]), ["api-blue-test"])
        self.assertEqual(spec["services"]["api-blue-test"]["environment"]["A"], "$$value")
        self.assertEqual(spec["services"]["api-blue-test"]["ports"], [])
        self.assertTrue(spec["networks"]["default"]["external"])

    def test_gateway_recovers_after_failed_candidate_probe(self):
        with patch.object(site, "verify_api_owner"), patch.object(site, "stage_static"), \
             patch.object(site, "wait_service"), patch.object(site, "port", return_value=1090), \
             patch.object(site, "active_tag", return_value="blue"), patch.object(site, "read_state"), \
             patch.object(site, "probe_candidate", side_effect=[RuntimeError("probe failure"), None]), \
             patch.object(site, "reload_gateway") as reload:
            with self.assertRaisesRegex(RuntimeError, "probe failure"):
                site.switch_gateway("blue", "green")
            self.assertEqual([call.args for call in reload.call_args_list],
                             [("green", site.GATEWAY), ("blue", site.GATEWAY)])

    def test_render_limits_static_root_to_release_and_preserves_health_status(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(site, "CONTROL_ROOT", Path(tmp)):
            directory = Path(tmp) / "demo"
            (directory / "nginx").mkdir(parents=True)
            (directory / "release.json").write_text('{"slot":"green"}')
            template = (site.ROOT / "deploy/nginx/default.conf").read_text()
            config = site.config_for(template, site.names("demo")["api"])
            (directory / "nginx/default.conf").write_text(config)
            result = site.render_gateway("demo")
            self.assertIn("root /srv/site/demo;", result)
            self.assertEqual(result.count("X-Site-Release demo always;"), 2)
            self.assertEqual(site.upstreams(result), ("write_project-api-green-demo", None))
            with self.assertRaises(RuntimeError):
                site.render_gateway("../demo")

    def test_publication_mount_is_narrow_readonly_and_preserves_evidence(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(site, "RELEASE_ROOT", Path(directory)):
            args = site.publication_mount_args()
            evidence = Path(directory) / ".content-refresh" / "state.json"
            evidence.write_text('{"phase":"complete"}')
            self.assertEqual(site.publication_mount_args(), args)
            self.assertEqual(evidence.read_text(), '{"phase":"complete"}')
            self.assertEqual(args[-1], f"{evidence.parent}:/run/wp-publication:ro")
            self.assertIn("WP_PUBLICATION_STATE_DIR=/run/wp-publication", args)

    def test_publication_mount_rejects_symlink_to_other_release_state(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(site, "RELEASE_ROOT", Path(directory)):
            (Path(directory) / ".content-refresh").symlink_to(Path(directory))
            with self.assertRaisesRegex(RuntimeError, "symlink"):
                site.publication_mount_args()

    def test_config_replaces_only_the_two_upstreams(self):
        original = 'set $backend "old-api";\nset $public "old-public";\nreturn 200 "ok";\n'
        result = site.config_for(original, "new-api", "new-public")
        self.assertEqual(result, 'set $backend "new-api";\nset $public "new-public";\nreturn 200 "ok";\n')

    def test_api_host_backend_follows_the_api_upstream(self):
        original = 'set $backend "old-api";\nset $public "old-public";\nset $api_backend "old-api";\n'
        result = site.config_for(original, "new-api", "new-public")
        self.assertEqual(result, 'set $backend "new-api";\nset $public "new-public";\nset $api_backend "new-api";\n')

    def test_ambiguous_upstreams_are_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "one \\$backend"):
            site.config_for('set $backend "a";\nset $backend "b";\nset $public "p";', "c", "q")

    def test_release_tag_cannot_escape_release_root(self):
        for tag in ("../other", "bad.name", "UPPER", "a" * 41):
            with self.subTest(tag=tag), self.assertRaises(RuntimeError):
                site.release(tag)
        artifact, _ = site.release("valid-123")
        self.assertEqual(artifact, site.ROOT / "releases" / "valid-123")
        self.assertFalse(site.state_path(artifact).is_relative_to(artifact))

    def test_ingress_requires_one_dual_loopback_binding(self):
        def item(name, bindings):
            return {"Name": "/" + name, "HostConfig": {"PortBindings": {"80/tcp": bindings}}}

        safe = item("safe", [{"HostIp": "127.0.0.1", "HostPort": "1090"},
                             {"HostIp": "::1", "HostPort": "1090"}])
        public = item("public", [{"HostIp": "0.0.0.0", "HostPort": "1090"}])
        with patch.object(site, "docker", return_value=SimpleNamespace(stdout="safe\npublic\n")), \
             patch.object(site, "inspect", side_effect={"safe": safe, "public": public}.get):
            self.assertIs(site.ingress(), safe)
        with patch.object(site, "docker", return_value=SimpleNamespace(stdout="public\n")), \
             patch.object(site, "inspect", return_value=public):
            with self.assertRaisesRegex(RuntimeError, "dual-loopback"):
                site.ingress()

    def _prune_fixture(self, root, running=()):
        """Releases old, middle (rollback target), live and stuck; returns calls made to docker."""
        release_root = root / "releases"
        control = release_root / ".site-release"
        for tag in ("old", "middle", "live", "stuck"):
            (release_root / tag).mkdir(parents=True)
            (control / tag).mkdir(parents=True)
        (control / "live" / "release.json").write_text(
            '{"tag": "live", "previous_edge": "wp-site-middle-edge"}')
        containers = {f"wp-site-{tag}-{role}" for tag in ("old", "middle", "live", "stuck") for role in ("api", "public", "edge")}
        images = {f"{repo}:{tag}" for repo in site.IMAGE_REPOSITORIES for tag in ("old", "middle", "live", "stuck")}
        calls = []

        def docker(*args, check=True):
            calls.append(args)
            if args[:2] == ("ps", "-a"):
                return SimpleNamespace(stdout="\n".join(sorted(containers)), returncode=0)
            if args[0] == "ps":
                return SimpleNamespace(stdout="\n".join(running), returncode=0)
            if args[0] == "images":
                return SimpleNamespace(stdout="\n".join(i.split(":")[1] for i in images if i.startswith(args[1] + ":")), returncode=0)
            if args[:2] == ("image", "inspect"):
                return SimpleNamespace(returncode=0 if args[2] in images else 1)
            return SimpleNamespace(stdout="", returncode=0)

        patches = [
            patch.object(site, "RELEASE_ROOT", release_root),
            patch.object(site, "CONTROL_ROOT", control),
            patch.object(site, "ROOT", root),
            patch.object(site, "docker", side_effect=docker),
            patch.object(site, "inspect", side_effect=lambda name: {"Name": name} if name in containers else None),
            patch.object(site, "ingress", return_value={"Name": "/wp-site-live-edge"}),
            patch.object(site, "stop_remove", side_effect=lambda name: calls.append(("stop_remove", name))),
        ]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)
        return release_root, calls

    def test_prune_keeps_live_and_rollback_target_and_skips_running_releases(self):
        with tempfile.TemporaryDirectory() as directory:
            release_root, calls = self._prune_fixture(Path(directory), running=("wp-site-stuck-api",))
            site.prune()
            self.assertEqual(sorted(path.name for path in release_root.iterdir() if not path.name.startswith(".")),
                             ["live", "middle", "stuck"])
            removed_images = {args[1] for args in calls if args[0] == "rmi"}
            self.assertEqual(removed_images, {"write_project-backend:old", "write_project-public:old"})
            self.assertEqual({args[1] for args in calls if args[0] == "stop_remove"},
                             {"wp-site-old-api", "wp-site-old-public", "wp-site-old-edge"})
            self.assertFalse(any({"-f", "--force"} & set(args) for args in calls if args[0] == "rmi"))

    def test_prune_dry_run_changes_nothing(self):
        with tempfile.TemporaryDirectory() as directory:
            release_root, calls = self._prune_fixture(Path(directory))
            site.prune(dry_run=True)
            self.assertTrue((release_root / "old").exists())
            self.assertFalse(any(args[0] in ("rmi", "stop_remove") for args in calls))

    def test_prune_refuses_without_live_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            release_root, _ = self._prune_fixture(Path(directory))
            (release_root / ".site-release" / "live" / "release.json").unlink()
            with self.assertRaisesRegex(RuntimeError, "no metadata"):
                site.prune()
            self.assertTrue((release_root / "old").exists())

    def test_snapshot_digest_detects_mutation_and_rejects_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "index.html").write_text("first")
            before = site.snapshot_digest(root)
            (root / "index.html").write_text("second")
            self.assertNotEqual(before, site.snapshot_digest(root))
            (root / "outside").symlink_to("/etc/passwd")
            with self.assertRaisesRegex(RuntimeError, "symlink"):
                site.snapshot_digest(root)

    def test_preview_retries_unreachable_ipv4_binding(self):
        health_checks = []

        def fake_code(base, route, timeout=15):
            health_checks.append(base)
            if len(health_checks) <= 5:
                raise TimeoutError("preview IPv4 port did not accept connections")
            return 200

        with patch.object(site, "compose_service") as docker, \
             patch.object(site, "port", return_value=33001), \
             patch.object(site, "code", side_effect=fake_code), \
             patch.object(site, "stop_remove") as stop_remove, \
             patch.object(site.time, "sleep"):
            site.edge("preview", Path("/config"), Path("/static"), "preview-alias")

        self.assertEqual(docker.call_count, 2)
        stop_remove.assert_called_once_with("preview")
        self.assertEqual(health_checks[-2:], ["http://127.0.0.1:33001", "http://[::1]:33001"])

    def test_fixed_ingress_is_never_retried_before_activation_probe(self):
        with patch.object(site, "compose_service") as docker, patch.object(site, "port") as port:
            site.edge("live", Path("/config"), Path("/static"), "live-alias", fixed=True)
        docker.assert_called_once()
        port.assert_not_called()

    def test_rsc_cache_gate_uses_isolated_preview(self):
        with patch.object(site, "port", return_value=33229), patch.object(site, "command") as command:
            site.probe_rsc_cache_boundary("candidate")
        command.assert_called_once_with(
            site.sys.executable, str(site.ROOT / "scripts/checks/check-rsc-cache-boundary.py"),
            "--base-url", "http://127.0.0.1:33229", "--sample-sitemap",
        )

    def test_retirement_keeps_live_and_immediate_rollback_services(self):
        states = {
            "live-edge": {"previous_edge": "prior-edge", "previous_api": "prior-api", "previous_public": "prior-public"},
            "prior-edge": {"previous_edge": "older-edge", "previous_api": "older-api", "previous_public": "older-public"},
            "older-edge": {"previous_edge": "legacy-edge", "previous_api": "legacy-api", "previous_public": "legacy-public"},
        }
        self.assertEqual(site.retired_ancestor_services("live-edge", states), [
            ("older-edge", "older-api", "older-public"),
            ("legacy-edge", "legacy-api", "legacy-public"),
        ])

    def test_retired_triplet_allows_complete_prune_but_rejects_partial_prune(self):
        with patch.object(site, "inspect", return_value=None):
            self.assertFalse(site.retired_triplet_present("old-edge", "old-api", "old-public", set()))
        with patch.object(site, "inspect", side_effect=lambda name: {"Name": name} if name == "old-edge" else None):
            with self.assertRaisesRegex(RuntimeError, "partially missing"):
                site.retired_triplet_present("old-edge", "old-api", "old-public", set())
        with self.assertRaisesRegex(RuntimeError, "overlap"):
            site.retired_triplet_present("old-edge", "live-api", "old-public", {"live-api"})

    def test_retirement_skips_partial_ancestor_but_stops_verified_older_services(self):
        current = {"tag": "live", "previous_api": "prior-api", "previous_public": "prior-public"}
        old = [("partial-edge", "partial-api", None), ("older-edge", "older-api", "older-public")]
        failure = site.PartialRetiredRelease("retired service container is partially missing: partial-edge")
        with patch.object(site, "ingress", return_value={"Name": "/live-edge"}), \
             patch.object(site, "release_states_by_edge", return_value={"live-edge": current}), \
             patch.object(site, "mount", return_value=Path("/unused")), \
             patch.object(Path, "read_text", return_value="fixture"), \
             patch.object(site, "upstreams", return_value=("live-api", "live-public")), \
             patch.object(site, "names", return_value={"api": "live-api", "public": "live-public"}), \
             patch.object(site, "service_roles", return_value=("api", "public")), \
             patch.object(site, "retired_ancestor_services", return_value=old), \
             patch.object(site, "retired_triplet_present", side_effect=[failure, True]), \
             patch.object(site, "running", return_value=True), patch.object(site, "docker") as docker:
            docker.return_value.stdout = ""
            site.retire_ancestors()
        stops = [call.args for call in docker.call_args_list if call.args[0] == "stop"]
        self.assertEqual(stops, [("stop", "-t", "10", "older-public"), ("stop", "-t", "10", "older-api")])

    def test_rollback_restarts_retired_previous_services_before_switching(self):
        target = {"edge": "live-edge", "old-check": "preview-edge"}
        state = {
            "previous_edge": "prior-edge", "previous_edge_id": "old-id",
            "previous_api": "prior-api", "previous_public": "prior-public",
            "previous_static": "/unused/static", "previous_config": "/unused/config",
            "previous_digest": "same", "baseline": {"/": 200},
        }
        running = {"live-edge": True, "prior-edge": False, "prior-api": False, "prior-public": False}
        events = []

        def fake_docker(*args, **_kwargs):
            events.append(args)
            if args[0] == "start":
                running[args[1]] = True
            elif args[0] == "stop":
                running[args[-1]] = False
            return SimpleNamespace(returncode=0)

        with patch.object(site, "state_and_names", return_value=(Path("/unused"), target, state)), \
             patch.object(site, "ingress", return_value={"Name": "/live-edge"}), \
             patch.object(site, "inspect", side_effect=lambda name: None if name == "preview-edge" else ({"Id": "old-id", "State": {"Running": False}} if name == "prior-edge" else {"Name": name})), \
             patch.object(site, "running", side_effect=lambda name: running.get(name, False)), \
             patch.object(site, "snapshot_digest", return_value="same"), \
             patch.object(site, "docker", side_effect=fake_docker), \
             patch.object(site, "wait_service", side_effect=lambda name, role: events.append(("ready", name, role))), \
             patch.object(site, "edge", side_effect=lambda *_args: events.append(("preview",))), \
             patch.object(site, "probe"), \
             patch.object(site, "stop_remove"):
            site.rollback("live")

        self.assertLess(events.index(("ready", "prior-api", "api")), events.index(("preview",)))
        self.assertLess(events.index(("ready", "prior-public", "public")), events.index(("preview",)))
        self.assertTrue(running["prior-edge"])
        self.assertFalse(running["live-edge"])

    def test_rollback_to_api_only_previous_release_skips_public_container(self):
        target = {"edge": "live-edge", "old-check": "preview-edge"}
        state = {
            "previous_edge": "prior-edge", "previous_edge_id": "old-id",
            "version": 2, "previous_api": "prior-api", "previous_public": None,
            "previous_static": "/unused/static", "previous_config": "/unused/config",
            "previous_digest": "same", "baseline": {"/": 200},
        }
        running = {"live-edge": True, "prior-edge": False, "prior-api": False, "prior-public": False}
        events = []

        def fake_docker(*args, **_kwargs):
            events.append(args)
            if args[0] == "start":
                running[args[1]] = True
            elif args[0] == "stop":
                running[args[-1]] = False
            return SimpleNamespace(returncode=0)

        with patch.object(site, "state_and_names", return_value=(Path("/unused"), target, state)), \
             patch.object(site, "ingress", return_value={"Name": "/live-edge"}), \
             patch.object(site, "inspect", side_effect=lambda name: None if name == "preview-edge" else ({"Id": "old-id", "State": {"Running": False}} if name == "prior-edge" else {"Name": name})), \
             patch.object(site, "running", side_effect=lambda name: running.get(name, False)), \
             patch.object(site, "snapshot_digest", return_value="same"), \
             patch.object(site, "docker", side_effect=fake_docker), \
             patch.object(site, "wait_service", side_effect=lambda name, role: events.append(("ready", name, role))), \
             patch.object(site, "edge", side_effect=lambda *_args: events.append(("preview",))), \
             patch.object(site, "probe"), \
             patch.object(site, "stop_remove"):
            site.rollback("live")

        self.assertLess(events.index(("ready", "prior-api", "api")), events.index(("preview",)))
        self.assertNotIn(("ready", "prior-public", "public"), events)
        self.assertTrue(running["prior-edge"])
        self.assertFalse(running["live-edge"])


class ApiOnlyReleaseTests(unittest.TestCase):
    def test_new_manifest_roles_and_legacy_compatibility(self):
        self.assertEqual(site.service_roles({}), ("api", "public"))
        self.assertEqual(site.service_roles({"version": 2}), ("api",))
        with self.assertRaisesRegex(RuntimeError, "unsupported"):
            site.service_roles({"version": 3})

    def test_api_only_upstream_rewrite_has_explicit_absent_public(self):
        source = 'set $backend "old-api";\nset $api_backend "old-api";\n'
        result = site.config_for(source, "candidate-api")
        self.assertEqual(site.upstreams(result), ("candidate-api", None))
        self.assertIn('set $api_backend "candidate-api";', result)

    def test_api_only_rejects_a_legacy_source_config(self):
        with self.assertRaisesRegex(RuntimeError, "cannot retain"):
            site.config_for('set $backend "api";\nset $public "public";\n', "candidate-api")

    def test_api_only_routes_serve_studio_and_redirect_legacy_public(self):
        expected = site.expected_routes({"version": 2})
        for route in ("/", "/login", "/studio/demos", "/api/public-bundle"):
            self.assertEqual(expected[route], 200)
        for route in ("/authors", "/resources", "/help"):
            self.assertEqual(expected[route], 308)
        self.assertEqual(site.expected_routes({})["/authors"], 200)

    def test_api_only_retirement_ignores_absent_public(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory)
            (config / "default.conf").write_text('set $backend "old-api";')
            edge = {"Mounts": [{"Destination": "/etc/nginx/conf.d", "Type": "bind", "Source": directory}]}
            with patch.object(site, "inspect", side_effect=lambda name: edge if name == "old-edge" else {"Name": name}), \
                 patch.object(site, "running", return_value=False):
                self.assertTrue(site.retired_triplet_present("old-edge", "old-api", None, {"live-api"}))

    def test_mixed_ancestry_retains_direct_rollback_target(self):
        states = {
            "live": {"version": 2, "previous_edge": "prior", "previous_api": "prior-api", "previous_public": None},
            "prior": {"version": 2, "previous_edge": "older", "previous_api": "older-api", "previous_public": "older-public"},
            "older": {"previous_edge": "legacy", "previous_api": "legacy-api", "previous_public": None},
        }
        self.assertEqual(site.retired_ancestor_services("live", states), [
            ("older", "older-api", "older-public"), ("legacy", "legacy-api", None)])


if __name__ == "__main__":
    unittest.main()
