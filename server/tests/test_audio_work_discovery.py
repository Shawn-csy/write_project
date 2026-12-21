import json

from scripts import check_audio_work_releases as discovery


def test_title_matching_handles_minor_catalog_variations():
    assert discovery.titles_match(
        discovery.normalize_title("【搜刮民財】精液稅務官強制搾取【中文短篇音聲】"),
        discovery.normalize_title("【搜刮民財】精液稅務官強○搾取【中文短篇音聲】"),
    )
    assert discovery.titles_match(
        discovery.normalize_title("超級廉價航空機上服務"),
        discovery.normalize_title("【空中紓壓】超級廉價航空機上服務【中文短篇音聲】"),
    )


def test_portaly_reads_subpages_and_product_labels(monkeypatch):
    data = {
        "props": {"pageProps": {"data": {
            "blocks": [],
            "pages": {"one": {"title": "作品", "blocks": {"a": {
                "items": [{"linkId": "product", "label": "作品名稱"}]
            }}}},
            "links": {"product": {"url": "https://www.myacg.com.tw/goods_detail.php?gid=1234567"}},
        }}}
    }
    html = '<script id="__NEXT_DATA__" type="application/json">' + json.dumps(data) + '</script>'
    monkeypatch.setattr(discovery, "get_text", lambda _url: html)
    items = discovery.portaly_items("https://example.com")
    assert len(items) == 1
    assert items[0]["key"] == "official:1234567"
    assert "作品名稱" in items[0]["title"]


def test_catalog_match_by_product_id_or_title():
    existing = {"urls": set(), "tokens": {"RJ01234567"}, "titles": {discovery.normalize_title("作品名稱")}}
    assert discovery.is_in_catalog({"url": "https://dlaf.jp/example/RJ01234567.html", "title": "別名"}, existing)
    assert discovery.is_in_catalog({"url": "https://cxc.today/item/1", "title": "作品名稱"}, existing)


def test_dlsite_follows_circle_pages_and_keeps_only_released_audio(monkeypatch):
    def work(product_id, category, maker="RG65763"):
        return f"""
            <li data-component="search-result-item" data-list_item_product_id="{product_id}">
              <input class="__product_attributes" value="{maker},adl,{category},SND">
              <a data-component="search-result-title-link"
                 href="https://www.dlsite.com/maniax/work/=/product_id/{product_id}.html?locale=zh_TW">
                音聲 &amp; 作品 {product_id}
              </a>
            </li>"""

    def get_text(url):
        assert "locale=zh_TW" in url
        if "/page/1/" in url:
            works = work("RJ123456", "SOU") + work("RJ123457", "ADV") + work("RJ123458", "SOU", "RG11111")
            pagination = '<div class="global_pagination"><a href="/circle/=/page/2/maker_id/RG65763.html">2</a></div>'
        else:
            assert "/page/2/" in url
            works = work("RJ01234567", "SOU")
            pagination = ""
        return f'<div id="search_result_list">{works}</div>{pagination}{work("RJ123459", "SOU")}'

    monkeypatch.setattr(discovery, "get_text", get_text)
    items = discovery.dlsite_items("maniax", "RG65763")
    assert [item["key"] for item in items] == ["dlsite:RJ123456", "dlsite:RJ01234567"]
    assert items[0]["title"] == "音聲 & 作品 RJ123456"
    assert items[0]["url"] == "https://www.dlsite.com/maniax/work/=/product_id/RJ123456.html"
    assert discovery.product_token(items[0]["url"]) == "RJ123456"


def test_verified_dlsite_snapshot_is_excluded_even_when_dev_is_empty(db_session):
    _, sources, reviewed = discovery.load_dlsite_catalog(db_session)
    assert {"RJ01778116", "RJ01773600", "RJ01753389"} <= reviewed
    assert any(config[1] == "dlsite" for config in sources.values())
