"""Optional maintenance helper. Run from the repository root with fonttools[woff] and lxml."""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path("public/fonts")
font = TTFont(root / "HuWenMingChaoTi.woff2", recalcTimestamp=False)
# No runtime articles, secrets or private work-in-progress files.
sources = ["public/index.html", "public/app.js", "public/reading-list.js", "public/styles.css", "src/demo-articles.js"]
characters = "".join(Path(p).read_text(encoding="utf8") for p in sources)
characters += "全部年份搜索标题摘要篇无结果清空筛选重置目录复制文章链接已用时约分钟阅读加载更多失效复制成功按住选择长按暂未找到匹配换个关键词试试订阅分享…·—×→←↑↓↗年月日"
characters += "星期一二三四五六日0123456789:"
plan = subset.Subsetter()
plan.populate(text=characters)
plan.subset(font)
font.flavor = "woff2"
font.save(root / "HuiwenFirst.woff2")
print(f"{len(font.getBestCmap())} code points in the first download")
