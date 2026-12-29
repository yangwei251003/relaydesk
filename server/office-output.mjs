// Small, editable OOXML exports. Text only, no embedded objects, formulas,
// external relationships or macros. No program or Office installation needed.
import { zipSync, unzipSync, strToU8 } from 'fflate'
import { openSync, closeSync, writeFileSync, readFileSync, fsyncSync } from 'node:fs'
import { dirname } from 'node:path'
import { guard, DeskError, sha } from './guards.mjs'
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const ns = 'http://schemas.openxmlformats.org/'
const rel = ns + 'officeDocument/2006/relationships'
function x(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
function relationships(items) {
  return (
    xml +
    '<Relationships xmlns="' +
    ns +
    'package/2006/relationships">' +
    items
      .map(
        ([type, file], i) =>
          '<Relationship Id="rId' +
          (i + 1) +
          '" Type="' +
          rel +
          '/' +
          type +
          '" Target="' +
          file +
          '"/>',
      )
      .join('') +
    '</Relationships>'
  )
}
function container(parts, main, types) {
  parts['_rels/.rels'] = relationships([['officeDocument', main]])
  parts['[Content_Types].xml'] =
    xml +
    '<Types xmlns="' +
    ns +
    'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    Object.entries(types)
      .map(
        ([file, type]) =>
          '<Override PartName="/' +
          file +
          '" ContentType="application/vnd.openxmlformats-officedocument.' +
          type +
          '+xml"/>',
      )
      .join('') +
    '</Types>'
  const payload = Object.fromEntries(Object.entries(parts).map(([key, v]) => [key, strToU8(v)]))
  return { payload, bytes: zipSync(payload, { level: 5 }) }
}
function word(title, paragraphs, rows) {
  const w = ns + 'wordprocessingml/2006/main'
  const styles = [
    ['Normal', 'Normal', 22, '253143', false],
    ['Title', 'Title', 40, '173A66', true],
    ['Heading1', 'heading 1', 30, '184C90', true],
    ['Heading2', 'heading 2', 25, '184C90', true],
    ['TableHeader', 'Table Header', 20, 'FFFFFF', true],
    ['TableText', 'Table Text', 20, '253143', false],
  ]
  const styleXml =
    xml +
    '<w:styles xmlns:w="' +
    w +
    '">' +
    styles
      .map(
        ([id, name, size, color, bold], i) =>
          '<w:style w:type="paragraph" w:styleId="' +
          id +
          '"' +
          (!i ? ' w:default="1"' : '') +
          '><w:name w:val="' +
          name +
          '"/>' +
          (i ? '<w:basedOn w:val="Normal"/>' : '') +
          '<w:qFormat/><w:pPr>' +
          (i > 0 && i < 4 ? '<w:keepNext/>' : '') +
          '<w:spacing w:before="' +
          (i >= 4 ? 70 : i ? 200 : 0) +
          '" w:after="' +
          (i >= 4 ? 70 : 140) +
          '" w:line="330" w:lineRule="auto"/>' +
          (i === 2 || i === 3 ? '<w:outlineLvl w:val="' + (i - 2) + '"/>' : '') +
          '</w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="微软雅黑"/>' +
          (bold ? '<w:b/>' : '') +
          '<w:color w:val="' +
          color +
          '"/><w:sz w:val="' +
          size +
          '"/></w:rPr></w:style>',
      )
      .join('') +
    '</w:styles>'
  function para(text, style) {
    return (
      '<w:p><w:pPr><w:pStyle w:val="' +
      style +
      '"/></w:pPr><w:r>' +
      text
        .split(/\r?\n/)
        .map((line) => '<w:t xml:space="preserve">' + x(line) + '</w:t>')
        .join('<w:br/>') +
      '</w:r></w:p>'
    )
  }
  let body = title ? para(title, 'Title') : ''
  for (const value of paragraphs) {
    const h = value.match(/^(#{1,2}) /)
    body += para(value.slice(h?.[0].length || 0), h ? 'Heading' + h[1].length : 'Normal')
  }
  if (rows.length) {
    const width = Math.floor(9100 / rows[0].length)
    body +=
      '<w:tbl><w:tblPr><w:tblW w:w="9100" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
      rows[0].map(() => '<w:gridCol w:w="' + width + '"/>').join('') +
      '</w:tblGrid>' +
      rows
        .map(
          (row, r) =>
            '<w:tr>' +
            (!r ? '<w:trPr><w:tblHeader/></w:trPr>' : '') +
            row
              .map(
                (value) =>
                  '<w:tc><w:tcPr><w:tcW w:w="' +
                  width +
                  '" w:type="dxa"/><w:shd w:fill="' +
                  (!r ? '205080' : r % 2 ? 'EDF4FB' : 'F8FAFC') +
                  '"/></w:tcPr>' +
                  para(value, r ? 'TableText' : 'TableHeader') +
                  '</w:tc>',
              )
              .join('') +
            '</w:tr>',
        )
        .join('') +
      '</w:tbl>'
  }
  return container(
    {
      'word/document.xml':
        xml +
        '<w:document xmlns:w="' +
        w +
        '"><w:body>' +
        body +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1340" w:right="1400" w:bottom="1340" w:left="1400" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>',
      'word/styles.xml': styleXml,
      'word/_rels/document.xml.rels': relationships([['styles', 'styles.xml']]),
    },
    'word/document.xml',
    {
      'word/document.xml': 'wordprocessingml.document.main',
      'word/styles.xml': 'wordprocessingml.styles',
    },
  )
}
function sheet(title, rows) {
  const ss = ns + 'spreadsheetml/2006/main'
  const name = title || '数据'
  guard(
    name.length <= 31 && !/[\\/*?:\[\]]/.test(name) && !/^'|'$/.test(name) && !!name.trim(),
    '请提供有效的工作表名，最多 31 个字符',
  )
  const ref = (col, row) => String.fromCharCode(65 + col) + (row + 1)
  const size = 'A1:' + ref(rows[0].length - 1, rows.length - 1)
  const cols = rows[0]
    .map((_, i) => {
      const width = Math.max(
        11,
        Math.min(
          52,
          3 + Math.max(...rows.map((r) => r[i].slice(0, 50).replace(/[^\x00-\x7f]/g, 'xx').length)),
        ),
      )
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + width + '" customWidth="1"/>'
    })
    .join('')
  const body = rows
    .map(
      (row, r) =>
        '<row r="' +
        (r + 1) +
        '"' +
        (!r ? ' ht="24" customHeight="1"' : '') +
        '>' +
        row
          .map((v, c) => {
            const start = '<c r="' + ref(c, r) + '" s="' + (!r ? 1 : 0) + '"'
            if (r && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v) && v.replace(/[-.]/g, '').length <= 15)
              return start + '><v>' + v + '</v></c>'
            return start + ' t="inlineStr"><is><t xml:space="preserve">' + x(v) + '</t></is></c>'
          })
          .join('') +
        '</row>',
    )
    .join('')
  return container(
    {
      'xl/workbook.xml':
        xml +
        '<workbook xmlns="' +
        ss +
        '" xmlns:r="' +
        rel +
        '"><sheets><sheet name="' +
        x(name) +
        '" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': relationships([
        ['worksheet', 'worksheets/sheet1.xml'],
        ['styles', 'styles.xml'],
      ]),
      'xl/worksheets/sheet1.xml':
        xml +
        '<worksheet xmlns="' +
        ss +
        '"><dimension ref="' +
        size +
        '"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
        cols +
        '</cols><sheetData>' +
        body +
        '</sheetData><autoFilter ref="' +
        size +
        '"/></worksheet>',
      'xl/styles.xml':
        xml +
        '<styleSheet xmlns="' +
        ss +
        '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF205080"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    },
    'xl/workbook.xml',
    {
      'xl/workbook.xml': 'spreadsheetml.sheet.main',
      'xl/worksheets/sheet1.xml': 'spreadsheetml.worksheet',
      'xl/styles.xml': 'spreadsheetml.styles',
    },
  )
}
export function saveOffice(loc, a, signal) {
  const file = loc.resolve(a.path, true, true)
  const { title, paragraphs, rows } = a
  const docx = /\.docx$/i.test(file)
  guard(docx || /\.xlsx$/i.test(file), '请使用新的 .docx 或 .xlsx 文件名')
  loc.directory(dirname(file))
  guard(
    Array.isArray(paragraphs) && paragraphs.length <= 400 && Array.isArray(rows) && rows.length <= 1000,
    '段落最多 400 个，表格最多 1000 行',
  )
  guard(
    docx ? paragraphs.length || rows.length : rows.length && !paragraphs.length,
    docx ? '请提供段落或表格' : '请提供表格，工作簿不接受正文段落',
  )
  const width = rows[0]?.length || 0
  guard(
    !rows.length ||
      (width >= 1 &&
        width <= (docx ? 8 : 26) &&
        rows.every((row) => Array.isArray(row) && row.length === width)),
    '每行应有相同的列数，Word 最多 8 列，Excel 最多 26 列',
  )
  let total = 0
  for (const v of [title, ...paragraphs, ...rows.flat()]) {
    guard(
      typeof v === 'string' &&
        v.length <= 12000 &&
        !/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(v),
      '文档内容包含无效字符或单个段落过长',
    )
    total += v.length
  }
  guard(total <= 150000, '文档过长，请拆分为多份文件')
  const { payload, bytes } = docx ? word(title, paragraphs, rows) : sheet(title, rows)
  signal.throwIfAborted()
  guard(loc.resolve(file, true, true) === file, '目标位置已改变')
  let fd
  try {
    fd = openSync(file, 'wx', 0o600)
    writeFileSync(fd, bytes)
    fsyncSync(fd)
  } catch (e) {
    throw new DeskError(
      e.code === 'EEXIST'
        ? '该文件已存在。为保留原件，请提供新文件名'
        : '文档写入失败，请检查路径、空间和权限，核对是否留下未完成的文件',
    )
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  const check = readFileSync(loc.resolve(file))
  guard(check.equals(bytes), '文档写回内容不一致，请核对文件')
  const parts = unzipSync(check)
  guard(
    Object.keys(parts).length === Object.keys(payload).length &&
      Object.entries(payload).every(([k, v]) => Buffer.from(v).equals(parts[k])),
    'Office 文档结构核验失败',
  )
  return {
    file,
    report: {
      path: loc.label(file),
      bytes: check.length,
      sha256: sha(check),
      format: docx ? 'docx' : 'xlsx',
      paragraphs: paragraphs.length,
      rows: rows.length,
      columns: width,
      packageVerified: true,
      openedInOffice: false,
    },
  }
}
