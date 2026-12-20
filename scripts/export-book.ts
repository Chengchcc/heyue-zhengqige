#!/usr/bin/env bun
/**
 * Full-book publisher for 《河岳正气歌》 (5 Volumes, 60 Chapters, v2.0).
 *
 * Exports:
 *   - dist/河岳正气歌-全本.md
 *   - dist/河岳正气歌-全本.txt
 *   - dist/河岳正气歌-全本.epub  (EPUB 3 + NCX TOC, validated XML)
 *   - dist/分册/河岳正气歌-第{一..五}册.{md,txt}
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

interface VolumeMeta {
  num: number;
  cnNum: string;
  title: string;
  period: string;
  quName?: string;
  epigraphs?: string[];
  chapters: number[];
}

interface ChapterData {
  num: number;
  vol: number;
  title: string;
  slug: string;
  paragraphs: string[]; // '---' marks a scene break
  cjkCount: number;
}

const ROOT = resolve(import.meta.dir, '..');
const DIST = join(ROOT, 'dist');
const VOL_DIST = join(DIST, '分册');
const ILLUS_DIR = join(ROOT, 'assets', 'illustrations');

const BOOK_TITLE = '河岳正气歌';
const BOOK_SUBTITLE = '元大德年间长篇历史武侠小说（五册六十回全本）';
const BOOK_EPIGRAPH = '天地有正气，杂然赋流形；下则为河岳，上则为日星。——文天祥《正气歌》';
const BOOK_AUTHOR = '河岳正气歌写作组';
const BOOK_UUID = 'urn:uuid:7e4b6c1a-1303-1307-8a50-heyuezhengqige';

const VOLUMES: VolumeMeta[] = [
  {
    num: 1,
    cnNum: '第一册',
    title: '江南朱张大狱',
    period: '元大德六年腊月至七年夏（1302—1303）· 第一回至第十二回',
    quName: '【临江仙】',
    epigraphs: [
      '寒雪孤灯照海港，巨桅千尺苍茫。金钞一纸动朱张。乱潮吞旧寨，细雨锁芦乡。',
      '铁拐横桥惊恶掌，素斋深院藏觞。承天寺里老兰香。孤舟载剑北，千里渡沧浪。',
    ],
    chapters: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  },
  {
    num: 2,
    cnNum: '第二册',
    title: '怀州变局与山西震牢',
    period: '元大德七年夏至八年正月（1303—1304）· 第十三回至第二十四回',
    quName: '【破阵子】',
    epigraphs: [
      '剑冷云台夜雨，仓空汴水秋声。割尽药田逐旧徒，独抱残躯出古城。孤枪护远征。',
      '地裂平阳崩狱，烟沉黑铁连营。大摔碑手穿重阵，风雪太行破敌兵。荒窑正气明。',
    ],
    chapters: [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24],
  },
  {
    num: 3,
    cnNum: '第三册',
    title: '溃堤决裂与洛阳法会',
    period: '元大德八年春至九年春（1304—1305）· 第二十五回至第三十六回',
    quName: '【满江红】',
    epigraphs: [
      '浊浪滔天，连阴雨、腐苇崩决。寒阶外、旧袍还罢，师恩永绝。槐驿茶棚戏群恶，洛阳古刹探幽穴。正秋风、血牌钉铜阶，青霜折。',
      '金幡动，奸谋灭。荒庙酒，旧盟揭。向伏牛深谷，冰涧磨铁。拆尽云台僵硬骨，化作沧浪春江雪。待归舟、试剑破盐帮，风烟彻。',
    ],
    chapters: [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36],
  },
  {
    num: 4,
    cnNum: '第四册',
    title: '江南荒年与怀州雪坡',
    period: '元大德九年夏至十一年正月（1305—1307）· 第三十七回至第四十八回',
    quName: '【念奴娇】',
    epigraphs: [
      '咸潮拍岸，正荒年、苏松千里泽国。东山暗仓，火照水、浅滩独挡寒镝。霜芦插剑，盐帮息浪，寒苇连天白。药坡深雪，旧师冷眼孤壁。',
      '遥望太行荒驿，孤枪敌西刀，血透寒帛。冷屋孤灯，算尽了、官场权谋机策。玉德帝崩，轻骑踏寒夜，冻云如墨。拒马冰河，马蹄直踏京陌。',
    ],
    chapters: [37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48],
  },
  {
    num: 5,
    cnNum: '第五册',
    title: '京畿双峰与居庸悲歌',
    period: '元大德十一年二月至深秋（1307）· 第四十九回至第六十回',
    quName: '【水龙吟】',
    epigraphs: [
      '大都雪瓦藏踪，南城暗巷惊铃语。双姝夜火，铜匕雪恨，死契灰舞。拒马河桥，孤枪折帜，血衣难住。向涿州雪道，百招飞刃，沧浪剑、弧刀去。',
      '老松青霜碎处，握空印、绯袍终误。居庸古桥，残躯横马，铁骑惊驻。上都新盟，孤忠无碑，西风谁诉。剩平江细雨，古井沉函，听春雷怒。',
    ],
    chapters: [49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60],
  },
];

function isSceneBreak(line: string): boolean {
  return /^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(line.trim());
}

function countCjk(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

function escapeXml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function loadChapter(vol: number, num: number): ChapterData {
  const pad = String(num).padStart(2, '0');
  const path = join(ROOT, 'drafts', `vol${vol}`, `ch${pad}.md`);
  const raw = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  const lines = raw.split('\n');
  const firstLine = (lines[0] ?? '').trim();
  if (!firstLine.startsWith('# ')) {
    throw new Error(`Missing H1 title in ${path}`);
  }
  const title = firstLine.replace(/^#\s+/, '').trim();
  const paragraphs: string[] = [];
  let cjkCount = 0;

  for (let i = 1; i < lines.length; i++) {
    const trimmed = (lines[i] ?? '').trim();
    if (!trimmed) continue;
    if (isSceneBreak(trimmed)) {
      if (paragraphs.length > 0 && paragraphs[paragraphs.length - 1] !== '---') {
        paragraphs.push('---');
      }
      continue;
    }
    paragraphs.push(trimmed);
    cjkCount += countCjk(trimmed);
  }

  return {
    num,
    vol,
    title,
    slug: `ch${pad}`,
    paragraphs,
    cjkCount,
  };
}

function renderVolumeMarkdown(vol: VolumeMeta, chapters: ChapterData[], includeBookHeader: boolean): string {
  const out: string[] = [];
  if (includeBookHeader) {
    out.push(`# 《${BOOK_TITLE}》${vol.cnNum} · ${vol.title}`);
    out.push('');
    out.push(`> ${vol.period}`);
    if (vol.quName && vol.epigraphs) {
      out.push(`>`);
      out.push(`> **${vol.quName}**`);
      for (const ep of vol.epigraphs) {
        out.push(`> *${ep}*`);
      }
    }
    out.push('');
    out.push('---');
    out.push('');
  } else {
    out.push(`## ${vol.cnNum} · ${vol.title}`);
    out.push('');
    out.push(`> ${vol.period}`);
    if (vol.quName && vol.epigraphs) {
      out.push(`>`);
      out.push(`> **${vol.quName}**`);
      for (const ep of vol.epigraphs) {
        out.push(`> *${ep}*`);
      }
    }
    out.push('');
  }

  const headingPrefix = includeBookHeader ? '##' : '###';
  const illusRelPrefix = includeBookHeader ? '../../assets/illustrations' : '../assets/illustrations';
  for (const ch of chapters) {
    out.push(`${headingPrefix} ${ch.title}`);
    out.push('');
    const illusPath = join(ILLUS_DIR, `${ch.slug}.jpg`);
    if (existsSync(illusPath)) {
      out.push(`![${ch.title}](${illusRelPrefix}/${ch.slug}.jpg)`);
      out.push('');
    }
    for (const p of ch.paragraphs) {
      if (p === '---') {
        out.push('* * *');
      } else {
        out.push(p);
      }
      out.push('');
    }
  }
  return out.join('\n').trimEnd() + '\n';
}

function renderVolumeTxt(vol: VolumeMeta, chapters: ChapterData[], includeBookHeader: boolean): string {
  const out: string[] = [];
  if (includeBookHeader) {
    out.push(`《${BOOK_TITLE}》`);
    out.push(`${vol.cnNum}　${vol.title}`);
    out.push(vol.period);
    out.push('');
  } else {
    out.push('========================================');
    out.push(`${vol.cnNum}　${vol.title}`);
    out.push(vol.period);
    out.push('========================================');
    out.push('');
  }

  if (vol.quName && vol.epigraphs) {
    out.push(vol.quName);
    for (const ep of vol.epigraphs) {
      out.push(`　　${ep}`);
    }
    out.push('');
  }

  for (const ch of chapters) {
    out.push('');
    out.push(ch.title);
    out.push('');
    for (const p of ch.paragraphs) {
      if (p === '---') {
        out.push('');
        out.push('　　　　*　　*　　*');
        out.push('');
      } else {
        out.push(`　　${p}`);
      }
    }
    out.push('');
  }

  return out.join('\n').replace(/\n{4,}/g, '\n\n\n').trimEnd() + '\n';
}

function buildEpub(allVolumes: { meta: VolumeMeta; chapters: ChapterData[] }[], totalCjk: number) {
  const stageDir = join(DIST, '.epub-stage');
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(join(stageDir, 'META-INF'), { recursive: true });
  mkdirSync(join(stageDir, 'OEBPS', 'text'), { recursive: true });
  mkdirSync(join(stageDir, 'OEBPS', 'styles'), { recursive: true });
  mkdirSync(join(stageDir, 'OEBPS', 'images'), { recursive: true });

  // 1. mimetype
  writeFileSync(join(stageDir, 'mimetype'), 'application/epub+zip', 'utf8');

  // 2. META-INF/container.xml
  writeFileSync(
    join(stageDir, 'META-INF', 'container.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`,
    'utf8',
  );

  // 3. CSS
  const css = `body {
  font-family: "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "STSong", serif;
  line-height: 1.85;
  margin: 0;
  padding: 0 0.6em;
  color: #1f1f1f;
}
h1.book-title {
  text-align: center;
  font-size: 2.1em;
  letter-spacing: 0.18em;
  margin-top: 2.5em;
  margin-bottom: 0.5em;
}
p.book-subtitle {
  text-align: center;
  font-size: 1em;
  color: #555;
  text-indent: 0;
  margin-bottom: 2em;
}
blockquote.epigraph {
  margin: 1.6em 1.2em;
  padding: 0.8em 1em;
  border-left: 3px solid #8b6f4e;
  color: #444;
  font-size: 0.95em;
}
blockquote.epigraph p {
  text-indent: 0;
  margin: 0.4em 0;
}
p.meta-note {
  text-align: center;
  text-indent: 0;
  color: #666;
  font-size: 0.9em;
  margin-top: 3em;
}
h1.vol-title {
  text-align: center;
  font-size: 1.6em;
  margin-top: 2.5em;
  margin-bottom: 0.4em;
  letter-spacing: 0.1em;
}
p.vol-period {
  text-align: center;
  text-indent: 0;
  color: #666;
  font-size: 0.92em;
  margin-bottom: 1.8em;
}
h2.ch-title {
  font-size: 1.28em;
  margin-top: 1.4em;
  margin-bottom: 1.2em;
  padding-bottom: 0.35em;
  border-bottom: 1px solid #d8d0c5;
  text-indent: 0;
}
figure.chapter-illus {
  margin: 0.9em auto 1.3em auto;
  text-align: center;
  page-break-inside: avoid;
}
figure.chapter-illus img {
  max-width: 92%;
  max-height: 78vh;
  height: auto;
  display: block;
  margin: 0 auto;
  border: 1px solid #d8d0c5;
}
p {
  text-indent: 2em;
  margin: 0.45em 0;
  text-align: justify;
}
hr.scene-break {
  border: none;
  text-align: center;
  margin: 1.3em 0;
}
hr.scene-break::after {
  content: "*   *   *";
  color: #888;
  letter-spacing: 0.3em;
}
nav ol {
  list-style-type: none;
  padding-left: 1.1em;
}
nav > ol {
  padding-left: 0;
}
nav li {
  margin: 0.3em 0;
}
nav a {
  text-decoration: none;
  color: #2b2b2b;
}
`;
  writeFileSync(join(stageDir, 'OEBPS', 'styles', 'book.css'), css, 'utf8');

  const wrapXhtml = (title: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
${body}
</body>
</html>
`;

  // 4. Title Page
  const illusCount = allVolumes.reduce(
    (s, v) => s + v.chapters.filter((c) => existsSync(join(ILLUS_DIR, `${c.slug}.jpg`))).length,
    0,
  );
  const titleBody = `<h1 class="book-title">${escapeXml(BOOK_TITLE)}</h1>
<p class="book-subtitle">${escapeXml(BOOK_SUBTITLE)}</p>
<blockquote class="epigraph">
  <p>${escapeXml(BOOK_EPIGRAPH)}</p>
</blockquote>
<p class="meta-note">全书五册六十回${illusCount > 0 ? ` · 三联版白描绣像插图 ${illusCount} 幅` : ''} · 正文汉字计 ${totalCjk.toLocaleString('en-US')} 字</p>`;
  writeFileSync(join(stageDir, 'OEBPS', 'text', 'title.xhtml'), wrapXhtml(BOOK_TITLE, titleBody), 'utf8');

  const manifestItems: { id: string; href: string; mediaType: string; properties?: string }[] = [
    { id: 'css', href: 'styles/book.css', mediaType: 'text/css' },
    { id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' },
    { id: 'ncx', href: 'toc.ncx', mediaType: 'application/x-dtbncx+xml' },
    { id: 'title', href: 'text/title.xhtml', mediaType: 'application/xhtml+xml' },
  ];
  const spineIds: string[] = ['title'];
  const navEntries: string[] = [`      <li><a href="text/title.xhtml">扉页</a></li>`];
  const ncxNavPoints: string[] = [];
  let playOrder = 1;

  ncxNavPoints.push(`    <navPoint id="np-${playOrder}" playOrder="${playOrder}">
      <navLabel><text>扉页</text></navLabel>
      <content src="text/title.xhtml"/>
    </navPoint>`);
  playOrder++;

  for (const { meta, chapters } of allVolumes) {
    const volId = `vol${meta.num}`;
    const volHref = `text/${volId}.xhtml`;
    const volHeading = `${meta.cnNum} · ${meta.title}`;

    const epHtml =
      meta.quName && meta.epigraphs
        ? `<blockquote class="epigraph">
  <p><strong>${escapeXml(meta.quName)}</strong></p>
${meta.epigraphs.map((e) => `  <p>${escapeXml(e)}</p>`).join('\n')}
</blockquote>`
        : '';

    const volBody = `<h1 class="vol-title">${escapeXml(volHeading)}</h1>
<p class="vol-period">${escapeXml(meta.period)}</p>
${epHtml}`;
    writeFileSync(join(stageDir, 'OEBPS', volHref), wrapXhtml(volHeading, volBody), 'utf8');
    manifestItems.push({ id: volId, href: volHref, mediaType: 'application/xhtml+xml' });
    spineIds.push(volId);

    const volPlayOrder = playOrder++;
    const chNavLis: string[] = [];
    const chNcxPoints: string[] = [];

    for (const ch of chapters) {
      const chHref = `text/${ch.slug}.xhtml`;
      const bodyParts = [`<h2 class="ch-title">${escapeXml(ch.title)}</h2>`];
      const srcImg = join(ILLUS_DIR, `${ch.slug}.jpg`);
      if (existsSync(srcImg)) {
        const imgHref = `images/${ch.slug}.jpg`;
        bodyParts.push(
          `<figure class="chapter-illus"><img src="../${imgHref}" alt="${escapeXml(ch.title)}"/></figure>`,
        );
        manifestItems.push({ id: `img-${ch.slug}`, href: imgHref, mediaType: 'image/jpeg' });
      }
      for (const p of ch.paragraphs) {
        if (p === '---') {
          bodyParts.push('<hr class="scene-break"/>');
        } else {
          bodyParts.push(`<p>${escapeXml(p)}</p>`);
        }
      }
      writeFileSync(join(stageDir, 'OEBPS', chHref), wrapXhtml(ch.title, bodyParts.join('\n')), 'utf8');
      manifestItems.push({ id: ch.slug, href: chHref, mediaType: 'application/xhtml+xml' });
      spineIds.push(ch.slug);

      chNavLis.push(`          <li><a href="${chHref}">${escapeXml(ch.title)}</a></li>`);
      const chOrder = playOrder++;
      chNcxPoints.push(`      <navPoint id="np-${chOrder}" playOrder="${chOrder}">
        <navLabel><text>${escapeXml(ch.title)}</text></navLabel>
        <content src="${chHref}"/>
      </navPoint>`);
    }

    navEntries.push(`      <li>
        <a href="${volHref}">${escapeXml(volHeading)}</a>
        <ol>
${chNavLis.join('\n')}
        </ol>
      </li>`);

    ncxNavPoints.push(`    <navPoint id="np-${volPlayOrder}" playOrder="${volPlayOrder}">
      <navLabel><text>${escapeXml(volHeading)}</text></navLabel>
      <content src="${volHref}"/>
${chNcxPoints.join('\n')}
    </navPoint>`);
  }

  // 5. nav.xhtml
  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>目录</title>
  <link rel="stylesheet" type="text/css" href="styles/book.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${navEntries.join('\n')}
    </ol>
  </nav>
</body>
</html>
`;
  writeFileSync(join(stageDir, 'OEBPS', 'nav.xhtml'), navXhtml, 'utf8');

  // 6. toc.ncx
  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${BOOK_UUID}"/>
    <meta name="dtb:depth" content="2"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(BOOK_TITLE)}</text></docTitle>
  <navMap>
${ncxNavPoints.join('\n')}
  </navMap>
</ncx>
`;
  writeFileSync(join(stageDir, 'OEBPS', 'toc.ncx'), tocNcx, 'utf8');

  // 7. content.opf
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${BOOK_UUID}</dc:identifier>
    <dc:title>${escapeXml(BOOK_TITLE)}</dc:title>
    <dc:creator>${escapeXml(BOOK_AUTHOR)}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:description>${escapeXml(BOOK_SUBTITLE)}</dc:description>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
${manifestItems
  .map(
    (m) =>
      `    <item id="${m.id}" href="${m.href}" media-type="${m.mediaType}"${m.properties ? ` properties="${m.properties}"` : ''}/>`,
  )
  .join('\n')}
  </manifest>
  <spine toc="ncx">
${spineIds.map((id) => `    <itemref idref="${id}"/>`).join('\n')}
  </spine>
</package>
`;
  writeFileSync(join(stageDir, 'OEBPS', 'content.opf'), opf, 'utf8');

  // 8. Optimize embedded illustrations + package & validate EPUB with Python stdlib + PIL
  const epubPath = join(DIST, `${BOOK_TITLE}-全本.epub`);
  const py = `
import os, sys, zipfile, xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image

stage, out_epub, illus_dir = sys.argv[1], sys.argv[2], sys.argv[3]
img_out = Path(stage) / 'OEBPS' / 'images'
img_count = 0
for src in sorted(Path(illus_dir).glob('ch*.jpg')):
    dst = img_out / src.name
    with Image.open(src) as im:
        im = im.convert('RGB')
        im.thumbnail((864, 1152), Image.Resampling.LANCZOS)
        im.save(dst, format='JPEG', quality=78, optimize=True, progressive=True)
    img_count += 1

xml_checked = 0
for root, _, files in os.walk(stage):
    for f in sorted(files):
        if f.endswith(('.xml', '.xhtml', '.opf', '.ncx')):
            ET.parse(os.path.join(root, f))
            xml_checked += 1

with zipfile.ZipFile(out_epub, 'w') as zf:
    zf.write(os.path.join(stage, 'mimetype'), 'mimetype', compress_type=zipfile.ZIP_STORED)
    for root, _, files in os.walk(stage):
        for f in sorted(files):
            full = os.path.join(root, f)
            rel = os.path.relpath(full, stage).replace('\\\\', '/')
            if rel == 'mimetype':
                continue
            ctype = zipfile.ZIP_STORED if rel.endswith('.jpg') else zipfile.ZIP_DEFLATED
            zf.write(full, rel, compress_type=ctype)

with zipfile.ZipFile(out_epub, 'r') as zf:
    infos = zf.infolist()
    assert infos[0].filename == 'mimetype' and infos[0].compress_type == zipfile.ZIP_STORED
    assert zf.testzip() is None
    print(f"EPUB_OK files={len(infos)} images={img_count} xml_validated={xml_checked} bytes={os.path.getsize(out_epub)}")
`;
  const res = spawnSync('python3', ['-c', py, stageDir, epubPath, ILLUS_DIR], { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`EPUB packaging failed:\n${res.stderr}\n${res.stdout}`);
  }
  console.log(res.stdout.trim());
  rmSync(stageDir, { recursive: true, force: true });
}

function main() {
  mkdirSync(VOL_DIST, { recursive: true });

  const allVolumes = VOLUMES.map((meta) => ({
    meta,
    chapters: meta.chapters.map((n) => loadChapter(meta.num, n)),
  }));

  const totalChapters = allVolumes.reduce((s, v) => s + v.chapters.length, 0);
  const totalCjk = allVolumes.reduce(
    (s, v) => s + v.chapters.reduce((cs, c) => cs + c.cjkCount, 0),
    0,
  );

  // Per-volume exports
  for (const { meta, chapters } of allVolumes) {
    writeFileSync(
      join(VOL_DIST, `${BOOK_TITLE}-${meta.cnNum}.md`),
      renderVolumeMarkdown(meta, chapters, true),
      'utf8',
    );
    writeFileSync(
      join(VOL_DIST, `${BOOK_TITLE}-${meta.cnNum}.txt`),
      renderVolumeTxt(meta, chapters, true),
      'utf8',
    );
  }

  // Full-book Markdown
  const mdHeader: string[] = [
    `# 《${BOOK_TITLE}》`,
    '',
    `> ${BOOK_SUBTITLE}`,
    `>`,
    `> ${BOOK_EPIGRAPH}`,
    `>`,
    `> 全书五册六十回 · 正文汉字计 ${totalCjk.toLocaleString('en-US')} 字`,
    '',
    '---',
    '',
    '## 目录',
    '',
  ];
  for (const { meta, chapters } of allVolumes) {
    mdHeader.push(`- **${meta.cnNum} · ${meta.title}**（${meta.period}）`);
    for (const ch of chapters) {
      mdHeader.push(`  - ${ch.title}`);
    }
  }
  mdHeader.push('', '---', '');

  const fullMd =
    mdHeader.join('\n') +
    '\n' +
    allVolumes.map(({ meta, chapters }) => renderVolumeMarkdown(meta, chapters, false)).join('\n---\n\n');
  writeFileSync(join(DIST, `${BOOK_TITLE}-全本.md`), fullMd, 'utf8');

  // Full-book TXT
  const txtHeader: string[] = [
    `《${BOOK_TITLE}》`,
    BOOK_SUBTITLE,
    BOOK_EPIGRAPH,
    `全书五册六十回 · 正文汉字计 ${totalCjk.toLocaleString('en-US')} 字`,
    '',
    '========================================',
    '目　录',
    '========================================',
    '',
  ];
  for (const { meta, chapters } of allVolumes) {
    txtHeader.push(`${meta.cnNum}　${meta.title}`);
    for (const ch of chapters) {
      txtHeader.push(`　　${ch.title}`);
    }
    txtHeader.push('');
  }
  const fullTxt =
    txtHeader.join('\n') +
    '\n' +
    allVolumes.map(({ meta, chapters }) => renderVolumeTxt(meta, chapters, false)).join('\n\n');
  writeFileSync(join(DIST, `${BOOK_TITLE}-全本.txt`), fullTxt, 'utf8');

  // Full-book EPUB 3
  buildEpub(allVolumes, totalCjk);

  console.log(`EXPORT_DONE volumes=${allVolumes.length} chapters=${totalChapters} total_cjk=${totalCjk}`);
  for (const { meta, chapters } of allVolumes) {
    const volCjk = chapters.reduce((s, c) => s + c.cjkCount, 0);
    console.log(`  ${meta.cnNum} ${meta.title}: ${chapters.length}回 | ${volCjk} 汉字`);
  }
}

main();
