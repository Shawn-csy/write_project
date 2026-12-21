#!/usr/bin/env python3
"""Release only this site's loopback ingress; leave PostgreSQL and other services running."""

import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
# Durable release files are mounted by the live ingress, so they live in one
# fixed place even when this script runs from another checkout (the deploy runner).
RELEASE_ROOT = Path(os.environ.get("WP_RELEASE_ROOT") or ROOT / "releases").resolve()
CONTROL_ROOT = RELEASE_ROOT / ".site-release"
NETWORK = "write_project_default"
ROUTES = ("/healthz", "/api/health/ready", "/api/public-bundle", "/", "/authors", "/audio-works", "/voice-actors", "/activities", "/demos", "/resources", "/help", "/license", "/login", "/studio/demos")
ORIGIN = "http://127.0.0.1:1090"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        return None


HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)


def publication_mount_args():
    """Expose only publication evidence, never the release control journals."""
    directory = RELEASE_ROOT / ".content-refresh"
    if directory.is_symlink():
        raise RuntimeError("publication state directory must not be a symlink")
    directory.mkdir(parents=True, exist_ok=True)
    return ("-e", "WP_PUBLICATION_STATE_DIR=/run/wp-publication",
            "-v", f"{directory}:/run/wp-publication:ro")


def demo_approval_mount_args():
    directory = Path(os.getenv("WP_DEMO_APPROVAL_QUEUE_HOST") or Path.home() / ".local/state/write-project/demo-approval-queue")
    if directory.is_symlink():
        raise RuntimeError("Demo approval notification queue must not be a symlink")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    return ("-e", "WP_DEMO_APPROVAL_QUEUE_DIR=/run/wp-demo-approval",
            "-e", "WP_DEMO_APPROVAL_WAKE_URL=http://host.docker.internal:11092/approval",
            "-v", f"{directory}:/run/wp-demo-approval")


def command(*args, check=True):
    result = subprocess.run(args, text=True, capture_output=True)
    if check and result.returncode:
        raise RuntimeError(f"{args[0]} {args[1]} failed: {result.stderr.strip()}")
    return result


def docker(*args, check=True):
    return command("docker", *args, check=check)


def inspect(name):
    result = docker("inspect", name, check=False)
    return json.loads(result.stdout)[0] if result.returncode == 0 else None


def running(name):
    item = inspect(name)
    return bool(item and item["State"]["Running"])


def mount(item, destination):
    matches = [part for part in item["Mounts"] if part["Destination"] == destination]
    if len(matches) != 1 or matches[0]["Type"] != "bind":
        raise RuntimeError(f"expected one bind mount at {destination}")
    return Path(matches[0]["Source"])


GATEWAY = "write_project-nginx-1"


def compose_service(name, image, memory, volumes, *, aliases=(), ports=(), env=None):
    """Start only the requested service. No orphan deletion, dependency or DB reconciliation."""
    service = {
        "container_name": name, "image": image, "mem_limit": memory, "restart": "unless-stopped",
        "networks": {"default": {"aliases": list(aliases)}},
        "volumes": [{"type": "bind", "source": str(src), "target": dest, "read_only": ro,
                     "bind": {"create_host_path": False}} for src, dest, ro in volumes],
        "ports": [{"target": 80, "host_ip": ip, "protocol": "tcp",
                   **({"published": str(number)} if number else {})} for ip, number in ports],
        "environment": env or {},
    }
    key = "nginx" if name == GATEWAY else name.removeprefix("wp-site-").removeprefix("write_project-")
    spec = {"services": {key: service}, "networks": {"default": {"external": True, "name": NETWORK}}}
    # No secrets on disk or argv. Escape Compose interpolation, including literal dollar signs.
    result = subprocess.run(["docker", "compose", "--env-file", "/dev/null", "-p", "write_project",
                             "-f", "-", "up", "-d", "--no-deps", "--no-recreate", "--pull", "never", key],
                            input=json.dumps(spec).replace("$", "$$"), text=True, capture_output=True,
                            env={**os.environ, "COMPOSE_REMOVE_ORPHANS": "false", "COMPOSE_IGNORE_ORPHANS": "true"})
    if result.returncode:
        raise RuntimeError(f"Compose failed for {name}: {result.stderr[-600:]}")


def start_api(tag, item, artifact):
    env = dict(entry.split("=", 1) for entry in item["Config"]["Env"])
    for key in ("NEXTJS_REVALIDATE_URL", "REVALIDATE_SECRET"):
        env.pop(key, None)
    env.update(DB_AUTO_CREATE_TABLES="0", DB_RUN_LEGACY_MIGRATIONS="0", TRUSTED_PROXY_HOSTNAME=GATEWAY)
    volumes = [(mount(item, "/data"), "/data", False), (mount(item, "/secrets"), "/secrets", True),
               (artifact, "/app/dist", True)]
    for args in (publication_mount_args(), demo_approval_mount_args()):
        for flag, value in zip(args[::2], args[1::2]):
            if flag == "-e":
                key, val = value.split("=", 1)
                env[key] = val
            else:
                src, dest, *mode = value.split(":")
                volumes.append((src, dest, mode == ["ro"]))
    name = names(tag)["api"]
    compose_service(name, f"write_project-backend:{tag}", "768m", volumes, env=env)
    actual = inspect(name)
    copied = dict(entry.split("=", 1) for entry in actual["Config"]["Env"])
    if any(copied.get(k) != v for k, v in env.items()):
        raise RuntimeError("Compose changed API environment values")


def gateway_paths():
    return CONTROL_ROOT / ".gateway", CONTROL_ROOT / ".static"


def render_gateway(tag):
    artifact, target = release(tag)
    source = (config_path(artifact) / "default.conf").read_text()
    if upstreams(source) != (target["api"], None) or source.count("root /usr/share/nginx/html;") != 1:
        raise RuntimeError("unexpected release config")
    source = source.replace("root /usr/share/nginx/html;", f"root /srv/site/{tag};")
    if "location = /healthz {" not in source:
        raise RuntimeError("missing health endpoint")
    return source.replace("location = /healthz {", f"location = /healthz {{\n    add_header X-Site-Release {tag} always;")


def stage_static(tag):
    artifact, _ = release(tag)
    digest = read_state(artifact)["candidate_digest"]
    if snapshot_digest(artifact) != digest:
        raise RuntimeError("static artifact digest mismatch")
    dest = gateway_paths()[1] / tag
    if not dest.exists():
        dest.parent.mkdir(exist_ok=True, parents=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            copy = Path(tmp) / "static"
            shutil.copytree(artifact, copy, symlinks=True)
            copy.rename(dest)
    if snapshot_digest(dest) != digest:
        raise RuntimeError("gateway static digest mismatch")


def active_tag(base=ORIGIN):
    with HTTP.open(base + "/healthz", timeout=3) as response:
        tag = response.headers.get("X-Site-Release", "")
    release(tag)
    return tag


def write_gateway(text):
    directory, _ = gateway_paths()
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as handle:
        handle.write(text)
    os.replace(handle.name, directory / "default.conf")


def start_gateway(name, number):
    config, static = gateway_paths()
    compose_service(name, "nginx:1.31.9-alpine", "128m",
                    [(config, "/etc/nginx/conf.d", True), (static, "/srv/site", True)],
                    ports=[("127.0.0.1", number), ("::1", number)])


def reload_gateway(tag, name=GATEWAY):
    write_gateway(render_gateway(tag))
    docker("exec", name, "nginx", "-t")
    docker("exec", name, "nginx", "-s", "reload")
    base = f"http://127.0.0.1:{port(name, '127.0.0.1')}"
    for _ in range(60):
        if active_tag(base) == tag:
            return
        time.sleep(.1)
    raise RuntimeError("nginx did not load release")


def switch_gateway(old, new, name=GATEWAY):
    verify_api_owner(new, names(new)["api"], {names(old)["api"]})
    stage_static(old)
    stage_static(new)
    wait_service(names(new)["api"], "api")
    base = f"http://127.0.0.1:{port(name, '127.0.0.1')}"
    if active_tag(base) != old:
        raise RuntimeError("live release changed before reload")
    try:
        reload_gateway(new, name)
        probe_candidate(name, read_state(RELEASE_ROOT / new))
    except BaseException:
        reload_gateway(old, name)
        probe_candidate(name, read_state(RELEASE_ROOT / old))
        raise


def logical_ingress(item):
    # Keep the release-specific identity consumed by deploy and content journals.
    if item["Name"] != "/" + GATEWAY:
        return item
    tag = active_tag()
    config, static = gateway_paths()
    if (mount(item, "/etc/nginx/conf.d") != config or mount(item, "/srv/site") != static
            or (config / "default.conf").read_text() != render_gateway(tag)):
        raise RuntimeError("live gateway mounts/config disagree with health probe")
    return {**item, "Name": "/" + names(tag)["edge"], "gateway": GATEWAY, "tag": tag}


def ingress_paths(item):
    if item.get("gateway"):
        artifact = RELEASE_ROOT / item["tag"]
        return artifact, config_path(artifact)
    return mount(item, "/usr/share/nginx/html"), mount(item, "/etc/nginx/conf.d")


def ingress():
    names = docker("ps", "--filter", "publish=1090", "--format", "{{.Names}}").stdout.splitlines()
    matches = []
    for name in names:
        item = inspect(name)
        bindings = item["HostConfig"]["PortBindings"].get("80/tcp", [])
        endpoints = {(binding["HostIp"], binding["HostPort"]) for binding in bindings}
        if endpoints == {("127.0.0.1", "1090"), ("::1", "1090")}:
            matches.append(item)
    if len(matches) != 1:
        raise RuntimeError(f"expected one dual-loopback site ingress on 1090; found {len(matches)}")
    return logical_ingress(matches[0])


def upstreams(config):
    names = []
    for variable in ("backend", "public"):
        found = re.findall(rf'^\s*set \${variable} "([A-Za-z0-9_.-]+)";', config, re.M)
        if len(found) > 1 or (variable == "backend" and not found):
            raise RuntimeError(f"expected one ${variable} upstream in site config")
        names.append(found[0] if found else None)
    return tuple(names)


def config_for(config, api, public=None):
    if upstreams(config)[1] is not None and public is None:
        raise RuntimeError("API-only config cannot retain a public upstream")
    for variable, name in (("backend", api), ("public", public), ("api_backend", api)):
        if name is None:
            continue
        config = re.sub(rf'^(\s*set \${variable} ")[A-Za-z0-9_.-]+(";)',
                        lambda match: match.group(1) + name + match.group(2), config, count=1, flags=re.M)
    return config


def code(base, route, timeout=15):
    try:
        with HTTP.open(base + route, timeout=timeout) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def port(name, ip):
    lines = docker("port", name, "80/tcp").stdout.splitlines()
    prefix = f"{ip}:" if ip == "127.0.0.1" else f"[{ip}]:"
    matches = [int(line.removeprefix(prefix)) for line in lines if line.startswith(prefix)]
    if len(matches) != 1:
        raise RuntimeError(f"missing {ip} port for {name}")
    return matches[0]


def probe(name, expected):
    ipv4 = f"http://127.0.0.1:{port(name, '127.0.0.1')}"
    ipv6 = f"http://[::1]:{port(name, '::1')}"
    for attempt in range(20):
        try:
            if code(ipv4, "/healthz", timeout=3) == 200 and code(ipv6, "/healthz", timeout=3) == 200:
                break
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(1)
    else:
        raise RuntimeError(f"{name} did not become healthy")
    for route, status in expected.items():
        actual = code(ipv4, route)
        if actual != status:
            raise RuntimeError(f"{name} {route}: expected {status}, got {actual}")
    docker("exec", name, "nginx", "-t")


def probe_rsc_cache_boundary(name):
    preview = f"http://127.0.0.1:{port(name, '127.0.0.1')}"
    command(sys.executable, str(ROOT / "scripts/checks/check-rsc-cache-boundary.py"),
            "--base-url", preview, "--sample-sitemap")


def stop_remove(name):
    if inspect(name):
        docker("stop", name, check=False)
        for _ in range(30):
            if not inspect(name):
                return
            if docker("rm", name, check=False).returncode == 0:
                return
            time.sleep(0.2)
        raise RuntimeError(f"could not remove {name}")


def edge(name, config, static, alias, fixed=False):
    number = 1090 if fixed else None
    for attempt in range(3 if not fixed else 1):
        compose_service(name, "nginx:1.31.9-alpine", "128m",
                        [(static, "/usr/share/nginx/html", True), (config, "/etc/nginx/conf.d", True)],
                        aliases=[alias], ports=[("127.0.0.1", number), ("::1", number)])
        if fixed:
            return
        for _ in range(5):
            try:
                ipv4 = f"http://127.0.0.1:{port(name, '127.0.0.1')}"
                ipv6 = f"http://[::1]:{port(name, '::1')}"
                if code(ipv4, "/healthz", timeout=1) == 200 and code(ipv6, "/healthz", timeout=1) == 200:
                    return
            except (OSError, urllib.error.URLError, RuntimeError):
                pass
            time.sleep(0.2)
        stop_remove(name)
    raise RuntimeError(f"{name} did not expose a healthy dual-loopback preview after {attempt + 1} attempts")


def slot_api(tag, slot):
    if slot not in ("blue", "green"):
        raise RuntimeError("invalid API slot")
    return f"write_project-api-{slot}-{tag}"


def names(tag):
    prefix = f"wp-site-{tag}"
    result = {role: f"{prefix}-{role}" for role in ("api", "public", "edge", "check", "old-check")}
    manifest = CONTROL_ROOT / tag / "release.json"
    if manifest.is_file():
        slot = json.loads(manifest.read_text()).get("slot")
        if slot:
            result["api"] = slot_api(tag, slot)
    return result


def release(tag):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", tag):
        raise RuntimeError("release tag must contain lowercase letters, digits or hyphens (max 40)")
    return RELEASE_ROOT / tag, names(tag)


def state_path(artifact):
    return CONTROL_ROOT / artifact.name / "release.json"


def config_path(artifact):
    return CONTROL_ROOT / artifact.name / "nginx"


def snapshot_digest(root):
    """Hash names and bytes; reject links that could escape a static mount."""
    digest = hashlib.sha256()
    for item in sorted(root.rglob("*")):
        if item.is_symlink():
            raise RuntimeError(f"symlink in release static tree: {item}")
        if item.is_file():
            digest.update(str(item.relative_to(root)).encode() + b"\0")
            digest.update(str(item.stat().st_size).encode() + b"\0")
            with item.open("rb") as handle:
                for block in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(block)
    return digest.hexdigest()


def read_state(artifact):
    state = json.loads(state_path(artifact).read_text())
    service_roles(state)  # Reject unsupported manifests before any mutation.
    return state


def service_roles(state):
    version = state.get("version", 1)
    if version not in (1, 2):
        raise RuntimeError(f"unsupported release manifest version: {version}")
    return ("api", "public") if version == 1 else ("api",)


def expected_routes(state):
    return {route: (308 if state.get("version", 1) == 2 and route not in
            ("/", "/healthz", "/api/health/ready", "/api/public-bundle", "/login", "/studio/demos") else 200)
            for route in ROUTES}


def probe_candidate(name, state):
    probe(name, expected_routes(state))
    if state.get("version", 1) == 1:
        probe_rsc_cache_boundary(name)
        return
    base = f"http://127.0.0.1:{port(name, '127.0.0.1')}"
    for route in ("/authors?sort=recent", "/read/probe.webp?source=release", "/resources/probe?x=1"):
        try:
            response = HTTP.open(base + route, timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            if response.status != 308 or response.headers.get("Location") != "https://open-scripts.shawnup.com" + route:
                raise RuntimeError(f"{name} canonical redirect mismatch: {route}")
    for route in ("/not-a-studio-route", "/readiness-unrelated"):
        if code(base, route) != 404:
            raise RuntimeError(f"{name} unknown route returned a soft 404: {route}")



def prepare(tag):
    artifact, target = release(tag)
    old_edge = ingress()
    if not old_edge.get("gateway"):
        raise RuntimeError("migrate the production ingress to Compose before deploying")
    slot = "green" if read_state(RELEASE_ROOT / old_edge["tag"])["slot"] == "blue" else "blue"
    target["api"] = slot_api(tag, slot)
    old_name = old_edge["Name"].lstrip("/")
    old_static, old_config = ingress_paths(old_edge)
    old_config_text = (old_config / "default.conf").read_text()
    source_config = (ROOT / "deploy" / "nginx" / "default.conf").read_text()
    old_api, old_public = upstreams(old_config_text)
    if upstreams(source_config)[1] is not None:
        raise RuntimeError("API-only release source config must not contain a public upstream")
    api_item = inspect(old_api)
    if not api_item or not running(old_api) or (old_public and not running(old_public)):
        raise RuntimeError("current API or public service is unavailable")
    if not old_static.is_relative_to(RELEASE_ROOT):
        raise RuntimeError("current static mount is not a durable release")
    if any(inspect(name) for name in target.values()):
        raise RuntimeError("target release containers already exist")
    source = ROOT / "dist" / "releases" / tag
    if not (source / "index.html").is_file():
        raise RuntimeError(f"missing candidate static build: {source}")
    for image in (f"write_project-backend:{tag}",):
        docker("image", "inspect", image)
    if artifact.exists() or (CONTROL_ROOT / tag).exists():
        raise RuntimeError(f"release tag already used: {tag}")
    baseline = {route: code(ORIGIN, route) for route in ROUTES}
    if baseline["/healthz"] != 200:
        raise RuntimeError("current ingress is unhealthy")
    source_digest = snapshot_digest(source)
    previous_digest = snapshot_digest(old_static)
    new_config = config_path(artifact)
    try:
        shutil.copytree(source, artifact, symlinks=True)
        if snapshot_digest(artifact) != source_digest:
            raise RuntimeError("candidate static copy differs from source")
        new_config.mkdir(parents=True)
        (new_config / "default.conf").write_text(config_for(source_config, target["api"]))
        metadata = {"version": 2, "tag": tag, "slot": slot, "previous_edge": old_name, "previous_edge_id": old_edge["Id"],
                    "previous_static": str(old_static), "previous_config": str(old_config),
                    "previous_api": old_api, "previous_public": old_public, "baseline": baseline,
                    "candidate_digest": source_digest, "previous_digest": previous_digest}
        state_path(artifact).write_text(json.dumps(metadata, indent=2) + "\n")
    except BaseException:
        shutil.rmtree(artifact, ignore_errors=True)
        shutil.rmtree(CONTROL_ROOT / tag, ignore_errors=True)
        raise
    started = []
    try:
        started.append(target["api"])
        start_api(tag, api_item, artifact)
        for role in ("api",):
            wait_service(target[role], role)
        started.append(target["check"])
        edge(target["check"], new_config, artifact, target["edge"])
        started.append(target["old-check"])
        edge(target["old-check"], old_config, old_static, old_name)
        probe_candidate(target["check"], metadata)
        probe(target["old-check"], baseline)
    except BaseException:
        for name in reversed(started):
            stop_remove(name)
        shutil.rmtree(artifact)
        shutil.rmtree(CONTROL_ROOT / tag)
        raise
    print(f"Prepared {tag}; current ingress is unchanged. Run activate --tag {tag} to switch.")


def state_and_names(tag):
    artifact, target = release(tag)
    state = read_state(artifact)
    if state["tag"] != tag:
        raise RuntimeError("release metadata tag mismatch")
    return artifact, target, state


def release_states_by_edge():
    states = {}
    for path in CONTROL_ROOT.glob("*/release.json"):
        state = json.loads(path.read_text())
        service_roles(state)
        tag = state.get("tag")
        if tag != path.parent.name:
            raise RuntimeError(f"release metadata tag mismatch: {path}")
        edge_name = names(tag)["edge"]
        if edge_name in states:
            raise RuntimeError(f"duplicate release metadata: {edge_name}")
        states[edge_name] = state
    return states


def retired_ancestor_services(live_edge, states):
    """Return generations older than the direct rollback target."""
    current = states.get(live_edge)
    if not current:
        raise RuntimeError("live release has no metadata")
    older = current["previous_edge"]
    seen = {live_edge}
    retired = []
    while older in states:
        if older in seen:
            raise RuntimeError("release ancestry cycle")
        seen.add(older)
        state = states[older]
        predecessor = state["previous_edge"]
        retired.append((predecessor, state["previous_api"], state.get("previous_public")))
        older = predecessor
    return retired


def wait_service(name, role):
    checks = {
        "api": ("python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:1091/api/health/ready', timeout=3)"),
        "public": ("node", "-e", "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"),
    }
    for _ in range(40):
        if docker("exec", name, *checks[role], check=False).returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError(f"{name} did not become ready")


class PartialRetiredRelease(RuntimeError):
    """A stale release was already only partially removed; never guess its identity."""


def retired_triplet_present(edge_name, api, public, protected):
    if {name for name in (api, public) if name} & protected:
        raise RuntimeError(f"retired services overlap the live rollback pair: {edge_name}")
    items = [inspect(name) for name in (edge_name, api, public) if name]
    if not any(items):
        return False  # An earlier cleanup already removed this whole generation.
    if not all(items):
        raise PartialRetiredRelease(f"retired service container is partially missing: {edge_name}")
    edge_item = items[0]
    if running(edge_name):
        raise RuntimeError(f"retired ingress must be stopped: {edge_name}")
    edge_config = mount(edge_item, "/etc/nginx/conf.d")
    if upstreams((edge_config / "default.conf").read_text()) != (api, public):
        raise RuntimeError(f"retired ingress upstream mismatch: {edge_name}")
    return True


def verify_api_owner(tag, api, protected):
    if not tag or api in protected or release(tag)[1]["api"] != api:
        raise RuntimeError("invalid retired API identity")
    item = inspect(api)
    if (item["Config"]["Image"] != f"write_project-backend:{tag}" or
            mount(item, "/app/dist") != RELEASE_ROOT / tag or
            item["HostConfig"]["NetworkMode"] != NETWORK or item["HostConfig"]["PortBindings"]):
        raise RuntimeError("retired API ownership mismatch")


def retire_ancestors(dry_run=False):
    live = ingress()
    live_name = live["Name"].lstrip("/")
    states = release_states_by_edge()
    current = states.get(live_name)
    if not current:
        raise RuntimeError("live release has no metadata")
    live_config = ingress_paths(live)[1]
    live_services = upstreams((live_config / "default.conf").read_text())
    expected = names(current["tag"])
    if live_services != (expected["api"], expected["public"] if "public" in service_roles(current) else None):
        raise RuntimeError("live ingress upstreams do not match release metadata")
    if not running(current["previous_api"]) or (current.get("previous_public") and not running(current["previous_public"])):
        raise RuntimeError("immediate rollback services must remain running")
    protected = {name for name in (*live_services, current["previous_api"], current.get("previous_public")) if name}
    retired = retired_ancestor_services(live_name, states)
    active_previews = [name for name in docker("ps", "--format", "{{.Names}}").stdout.splitlines()
                       if name.startswith("wp-site-") and name.endswith(("-check", "-old-check"))]
    if active_previews:
        raise RuntimeError(f"prepared previews are still running: {', '.join(active_previews)}")
    # Validate every candidate before stopping any service. An already partial
    # older generation cannot be safely identified via its ingress; leave it
    # alone, but do not let it block complete, independently verified ancestors.
    present = []
    for edge_name, api, public in retired:
        try:
            if live.get("gateway") and not inspect(edge_name) and not public and inspect(api):
                verify_api_owner(tag_of_edge(edge_name), api, protected)
                present.append((edge_name, api, public))
            elif retired_triplet_present(edge_name, api, public, protected):
                present.append((edge_name, api, public))
        except PartialRetiredRelease as error:
            print(f"Skipping {edge_name}: {error}; manual review required.", file=sys.stderr)
    for edge_name, api, public in present:
        if dry_run:
            print(f"Would retire {edge_name}: {api}, {public}")
            continue
        for name in (public, api):
            if name and running(name):
                docker("stop", "-t", "10", name)
        print(f"Retired {edge_name} API/public; containers and images remain for recovery.")


def activate(tag):
    artifact, target, state = state_and_names(tag)
    current = ingress()
    if current["Id"] != state["previous_edge_id"] or current["Name"].lstrip("/") != state["previous_edge"]:
        raise RuntimeError("ingress changed after prepare; prepare a fresh release")
    if snapshot_digest(artifact) != state["candidate_digest"]:
        raise RuntimeError("candidate static files changed after prepare")
    if snapshot_digest(Path(state["previous_static"])) != state["previous_digest"]:
        raise RuntimeError("previous static files changed after prepare")
    if any(not running(target[role]) for role in (*service_roles(state), "check", "old-check")):
        raise RuntimeError("prepared containers are not all running")
    probe_candidate(target["check"], state)
    probe(target["old-check"], state["baseline"])
    if not current.get("gateway"):
        raise RuntimeError("Compose gateway required")
    switch_gateway(current["tag"], tag)
    for role in ("check", "old-check"):
        try:
            stop_remove(target[role])
        except RuntimeError as error:
            print(f"Warning: preview cleanup: {error}", file=sys.stderr)
    print(f"Live release: {tag}. Rollback: rollback --tag {tag}")


def rollback(tag):
    _, target, state = state_and_names(tag)
    live = ingress()
    if live["Name"].lstrip("/") != target["edge"]:
        raise RuntimeError("this release is not the live ingress")
    if live.get("gateway"):
        prior = tag_of_edge(state["previous_edge"])
        if not prior or state["previous_api"] != names(prior)["api"]:
            raise RuntimeError("rollback metadata mismatch")
        switch_gateway(tag, prior)
        return
    previous = inspect(state["previous_edge"])
    if not previous or previous["Id"] != state["previous_edge_id"] or previous["State"]["Running"]:
        raise RuntimeError("previous ingress is missing or not stopped")
    if not inspect(state["previous_api"]) or (state.get("previous_public") and not inspect(state["previous_public"])):
        raise RuntimeError("previous API or public service container is missing")
    if snapshot_digest(Path(state["previous_static"])) != state["previous_digest"]:
        raise RuntimeError("previous static files changed after prepare")
    check_name = target["old-check"]
    if inspect(check_name):
        raise RuntimeError("previous preview name is occupied")
    started = []
    try:
        for role in ("api", "public"):
            name = state.get(f"previous_{role}")
            if not name:
                continue
            if not running(name):
                docker("start", name)
                started.append(name)
            wait_service(name, role)
        try:
            edge(check_name, state["previous_config"], state["previous_static"], state["previous_edge"])
            probe(check_name, state["baseline"])
        finally:
            stop_remove(check_name)
        try:
            docker("stop", "-t", "10", target["edge"])
            docker("start", state["previous_edge"])
            probe(state["previous_edge"], state["baseline"])
        except BaseException:
            if running(state["previous_edge"]):
                docker("stop", state["previous_edge"], check=False)
            if not running(target["edge"]):
                docker("start", target["edge"])
            probe_candidate(target["edge"], state)
            raise
    except BaseException:
        if running(target["edge"]):
            for name in reversed(started):
                docker("stop", "-t", "10", name, check=False)
        raise
    print(f"Restored previous ingress {state['previous_edge']}; candidate API/public remain available.")


def stop_prepared(tag):
    _, target, _ = state_and_names(tag)
    live = ingress()["Name"].lstrip("/")
    if target["edge"] in (live, release_states_by_edge()[live]["previous_edge"]):
        raise RuntimeError("cannot stop live or rollback services")
    for role in ("edge", "check", "old-check", "public", "api"):
        stop_remove(target[role])
    print(f"Stopped prepared containers for {tag}; immutable artifact remains.")


ROLES = ("api", "public", "edge", "check", "old-check")
IMAGE_REPOSITORIES = ("write_project-backend", "write_project-public")
EDGE_PATTERN = re.compile(r"wp-site-(.+)-edge")


def tag_of_edge(edge_name):
    match = EDGE_PATTERN.fullmatch(edge_name or "")
    return match.group(1) if match else None


def known_release_tags():
    """Every tag that still has a container, image, release directory or build output."""
    tags = set()
    for root in (RELEASE_ROOT, CONTROL_ROOT, ROOT / "dist" / "releases"):
        if root.is_dir():
            tags.update(path.name for path in root.iterdir() if path.is_dir() and not path.name.startswith("."))
    for line in docker("ps", "-a", "--format", "{{.Names}}").stdout.splitlines():
        match = re.fullmatch(r"write_project-api-(?:blue|green)-(.+)", line)
        if match:
            tags.add(match[1])
        for role in ROLES:
            if line.startswith("wp-site-") and line.endswith(f"-{role}"):
                tags.add(line[len("wp-site-"):-len(role) - 1])
                break
    for repository in IMAGE_REPOSITORIES:
        tags.update(tag for tag in docker("images", repository, "--format", "{{.Tag}}").stdout.split() if tag != "<none>")
    return {tag for tag in tags if re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", tag)}


def prune(dry_run=False):
    """Delete releases older than the live one and its rollback target.

    Retire-ancestors only stops old services; this removes their containers,
    images, durable static files, control data and build output. The live
    release and the release it rolls back to are always kept whole, and a
    release with any running container is skipped (it may be mid-deploy).
    """
    live_name = ingress()["Name"].lstrip("/")
    current = release_states_by_edge().get(live_name)
    if not current:
        raise RuntimeError("live release has no metadata; refusing to prune")
    keep = {current["tag"], tag_of_edge(current["previous_edge"])} - {None}
    if tag_of_edge(current["previous_edge"]) is None:
        raise RuntimeError(f"rollback target {current['previous_edge']} is not a site release; refusing to prune")
    running_names = set(docker("ps", "--format", "{{.Names}}").stdout.splitlines())
    removed = []
    for tag in sorted(known_release_tags() - keep):
        containers = [names(tag)[role] for role in ROLES if inspect(names(tag)[role])]
        busy = [name for name in containers if name in running_names]
        if busy:
            print(f"Skipping {tag}: still running {', '.join(busy)}")
            continue
        images = [f"{repository}:{tag}" for repository in IMAGE_REPOSITORIES
                  if docker("image", "inspect", f"{repository}:{tag}", check=False).returncode == 0]
        paths = [path for path in (RELEASE_ROOT / tag, CONTROL_ROOT / tag, gateway_paths()[1] / tag, ROOT / "dist" / "releases" / tag) if path.exists()]
        print(f"{'Would remove' if dry_run else 'Removing'} {tag}: "
              f"{len(containers)} container(s), {', '.join(images) or 'no images'}, {len(paths)} director(ies)")
        if dry_run:
            continue
        for name in containers:
            stop_remove(name)
        for image in images:
            # No force: an image some container still uses must stay.
            if docker("rmi", image, check=False).returncode != 0:
                print(f"  kept {image}: still in use")
        for path in paths:
            shutil.rmtree(path)
        removed.append(tag)
    # Build output of kept releases was copied into the durable release directory at prepare.
    for tag in sorted(keep):
        build = ROOT / "dist" / "releases" / tag
        if build.exists() and (RELEASE_ROOT / tag).exists():
            print(f"{'Would remove' if dry_run else 'Removing'} build output dist/releases/{tag} (copied at prepare)")
            if not dry_run:
                shutil.rmtree(build)
    print(f"Kept {', '.join(sorted(keep))}" + ("" if dry_run else f"; removed {len(removed)} older release(s)"))


def main():
    def interrupted(signum, frame):
        raise RuntimeError(f"site release interrupted by signal {signum}")

    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("status", "current-ingress", "current-api", "prepare", "activate", "rollback", "stop-prepared", "retire-ancestors", "prune"))
    parser.add_argument("--tag", default=os.environ.get("RELEASE_TAG"))
    parser.add_argument("--dry-run", action="store_true", help="show what retire-ancestors or prune would do without doing it")
    args = parser.parse_args()
    if args.dry_run and args.action not in ("retire-ancestors", "prune"):
        parser.error("--dry-run is only available with retire-ancestors and prune")
    if args.action == "status":
        item = ingress()
        print(f"Live ingress: {item.get('gateway') or item['Name'].lstrip('/')} ({item['Id'][:12]})")
        if item.get("gateway"):
            print(f"Release: {item['tag']} / {names(item['tag'])['api']}")
        print(f"Static: {ingress_paths(item)[0]}")
        print(f"Config: {ingress_paths(item)[1]}")
        return
    if args.action == "current-ingress":
        item = ingress()
        api, public = upstreams(ingress_paths(item)[1].joinpath("default.conf").read_text())
        print(json.dumps({"edge": item["Name"].lstrip("/"), "id": item["Id"],
                          "api": api, "public": public,
                          "static": str(ingress_paths(item)[0].resolve())}))
        return
    if args.action == "current-api":
        # The API container behind the live ingress, for jobs that must reuse its image and settings.
        item = ingress()
        api, _public = upstreams(ingress_paths(item)[1].joinpath("default.conf").read_text())
        print(api)
        return
    if args.action not in ("retire-ancestors", "prune") and not args.tag:
        parser.error("--tag or RELEASE_TAG is required")
    CONTROL_ROOT.mkdir(parents=True, exist_ok=True)
    with (CONTROL_ROOT / ".lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("another site release operation is running") from error
        if args.action == "retire-ancestors":
            retire_ancestors(dry_run=args.dry_run)
        elif args.action == "prune":
            prune(dry_run=args.dry_run)
        else:
            {"prepare": prepare, "activate": activate, "rollback": rollback,
             "stop-prepared": stop_prepared}[args.action](args.tag)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)
