
import json

from crud_ops.themes import CYPAR_MARKER_THEME


def test_builtin_marker_theme_is_persisted_and_readable_in_a_script(client):
    headers = {"X-User-ID": "author_1"}
    theme_id = CYPAR_MARKER_THEME["id"]
    base = {"title": "Themed script", "content": "第一章　開場\n方位：左・貼耳・高"}
    reserved = client.post("/api/themes", json={"id": theme_id, "name": "Override"}, headers=headers)
    assert reserved.status_code == 409

    another = client.post("/api/scripts", json=base, headers=headers).json()
    updated = client.put(f"/api/scripts/{another['id']}", json={"markerThemeId": theme_id}, headers=headers)
    assert updated.status_code == 200
    assert updated.json()["markerThemeId"] == theme_id

    created = client.post("/api/scripts", json={**base, "markerThemeId": theme_id, "isPublic": True}, headers=headers)
    assert created.status_code == 200
    script = created.json()
    assert script["markerThemeId"] == theme_id
    assert json.loads(script["markerTheme"]["configs"]) == CYPAR_MARKER_THEME["configs"]

    public_script = client.get(f"/api/public-scripts/{script['id']}")
    assert public_script.status_code == 200
    assert json.loads(public_script.json()["markerTheme"]["configs"]) == CYPAR_MARKER_THEME["configs"]
    assert client.put(f"/api/themes/{theme_id}", json={"name": "Override"}, headers=headers).status_code == 404


def test_creating_private_copy_honors_explicit_default_style(client):
    headers = {"X-User-ID": "author_1"}
    original = client.post("/api/scripts", json={
        "title": "Original", "content": "方位：左", "markerThemeId": CYPAR_MARKER_THEME["id"], "isPublic": True,
    }, headers=headers).json()
    response = client.post("/api/scripts", json={
        "title": "Converted", "content": "@左", "markerThemeId": "default", "isPublic": False,
    }, headers=headers)
    assert response.status_code == 200
    copy = response.json()
    assert copy["id"] != original["id"]
    assert copy["markerThemeId"] == "default"
    assert copy["content"] == "@左"
    assert client.get(f"/api/public-scripts/{copy['id']}").status_code == 404
    assert client.get(f"/api/scripts/{original['id']}", headers=headers).json()["content"] == "方位：左"

def test_public_script_author_settings(client):
    """Test validity of author settings in public scripts"""
    author_id = "author_1"
    headers = {"X-User-ID": author_id}
    
    # 1. Create Theme
    theme_payload = {
        "name": "Public Theme",
        "configs": json.dumps([{"id": "marker1", "color": "#FF0000"}]),
        "isPublic": True
    }
    res = client.post("/api/themes", json=theme_payload, headers=headers)
    theme_id = res.json()["id"]
    
    # 2. Create Script with that theme
    script_payload = {
        "title": "My Public Script",
        "content": "INT. TEST",
        "isPublic": True,
        "markerThemeId": theme_id
    }
    res = client.post("/api/scripts", json=script_payload, headers=headers)
    script_id = res.json()["id"]
    
    # 3. Fetch as Anonymous (or other user)
    # Note: get_script filters by ownerId usually, so we test the PUBLIC endpoint
    # Assuming crud.get_public_script logic or similar is exposed via /api/public-scripts/{id}
    # Wait, main.py has @app.get("/api/public-scripts/{script_id}")
    
    res = client.get(f"/api/public-scripts/{script_id}")
    assert res.status_code == 200
    data = res.json()
    
    # 4. Verify markerThemeId matches
    assert data["markerThemeId"] == theme_id
    # Note: The 'markerTheme' relationship might not be eagerly loaded depending on SQLAlchemy model
    # If standard fetch doesn't include it, frontend does separate fetch? 
    # Current frontend logic checks script.markerThemeId and fetches from /api/themes/public if needed.
    
def test_public_themes_list(client):
    """Test retrieving public themes"""
    author_id = "author_2"
    headers = {"X-User-ID": author_id}
    
    # Create Public Theme
    client.post("/api/themes", json={
        "name": "Public One",
        "configs": "[]",
        "isPublic": True
    }, headers=headers)
    
    # Create Private Theme
    client.post("/api/themes", json={
        "name": "Private One",
        "configs": "[]",
        "isPublic": False
    }, headers=headers)
    
    # Fetch Public Themes
    res = client.get("/api/themes/public")
    assert res.status_code == 200
    themes = res.json()
    
    names = [t["name"] for t in themes]
    assert "Public One" in names
    assert "Private One" not in names
