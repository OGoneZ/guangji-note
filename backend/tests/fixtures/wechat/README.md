# WeChat fixtures

Real WeChat pages are 2–3 MB: the article body is a few KB, the rest is inline
CSS and JS for the WeChat web shell. Committing whole pages would make every
clone pay for them, so each fixture here is a **reduced page** produced by
`scripts/wechat_make_fixture.py`.

The reducer only keeps what the extractor reads — meta tags, `#js_content`,
`#activity-name` / `#js_name`, and the inline constants (`create_time`,
`d.ct_str`, `d.nick_name`, `item_show_type`, `picture_page_info_list`) — and it
**refuses to write a fixture whose extraction differs from the original's**, so
these files are not hand-written approximations.

| file | source | what it pins down |
| --- | --- | --- |
| `article_semantic.html` | 升斗安全 | real `<h*>` headings, `.code-snippet__fix` blocks, images |
| `article_no_heading.html` | 绿盟科技 | no heading signal at all → `heading_source=none` |
| `short_text.html` | 轩辕的编程宇宙（文本分享） | 13-character body, no `#js_content` |
| `short_image.html` | 36氪（图片分享） | body in `meta description`, 13 `cdn_url` of which 4 are `is_qr_code` |
| `page_deleted.html` | 真实删除页 | HTTP 200 + "该内容已被发布者删除" |
| `page_violation.html` | 真实违规页 | HTTP 200 + 违规提示 |
| `page_empty.html` | 真实失效页 | HTTP 200, no body container at all |

Regenerate (the full corpus is a local, third-party sample set that stays out of
the repository):

```bash
python scripts/wechat_make_fixture.py /path/to/sample.html backend/tests/fixtures/wechat/name.html
python scripts/wechat_fidelity.py /path/to/samples       # whole-corpus fidelity report
```

The synthetic cases (hidden duplicate copies, promo tail, tables and embedded
players) live inline in `tests/test_wechat_article.py`: they encode rules the
corpus taught us, not pages.
