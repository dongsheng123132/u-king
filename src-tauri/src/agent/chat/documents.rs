//! 轻助手的成品格式。只写固定的 OOXML 部件，不执行脚本、公式或外部引用。
//! 路径和新建限制由调用方在同一个工作区写入事务内检查。
use flate2::{write::DeflateEncoder, Compression, Crc};
use serde_json::Value;
use std::fmt::Write as _;
use std::io::Write as _;

const XML: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SHEET: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const LIMIT: usize = 512 * 1024;

pub(super) struct Document {
    pub name: String,
    pub preview: String,
    pub bytes: Vec<u8>,
}

pub(super) fn render(args: &Value) -> Result<Document, String> {
    let name = args["name"].as_str().unwrap_or("").trim();
    let (stem, ext) = name.rsplit_once('.').ok_or("请指定文件名和扩展名。")?;
    if stem.trim().is_empty()
        || name.starts_with('.')
        || name.len() > 180
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
        || !super::workspace_fs::valid_name(name.as_ref())
    {
        return Err("请使用不含路径的普通文件名。".into());
    }
    let text = args["text"].as_str().unwrap_or("");
    if text.len() > LIMIT {
        return Err("文档太长，请拆分后保存。".into());
    }
    let (bytes, preview) = match ext.to_ascii_lowercase().as_str() {
        "xlsx" => workbook(&args["rows"])?,
        "md" | "txt" | "docx" => {
            if text.trim().is_empty() {
                return Err("请提供非空的 text 正文。".into());
            }
            let bytes = if ext.eq_ignore_ascii_case("docx") {
                word(text)?
            } else {
                text.as_bytes().to_vec()
            };
            (bytes, super::diff_cap(text))
        }
        _ => return Err("支持 .docx、.xlsx、.md、.txt 四种成品。".into()),
    };
    Ok(Document {
        name: name.into(),
        bytes,
        preview,
    })
}

fn escape(text: &str) -> String {
    text.chars()
        .filter(|&c| {
            matches!(c, '\t' | '\n' | '\r') || (c >= ' ' && c != '\u{fffe}' && c != '\u{ffff}')
        })
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// 固定的少量小部件。使用已有 flate2 的 CRC 和 DEFLATE，避免引入新的打包依赖。
fn package(main: &str, parts: &[(&str, &str, String)]) -> Result<Vec<u8>, String> {
    let mut types = format!(
        r#"{XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>"#
    );
    for (path, kind, _) in parts {
        if !kind.is_empty() {
            let _ = write!(
                types,
                r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>"#
            );
        }
    }
    types.push_str("</Types>");
    let rels = relationships(&[("officeDocument", main)]);
    let mut zip = Vec::new();
    let mut directory = Vec::new();
    let files = [
        ("[Content_Types].xml", types.as_str()),
        ("_rels/.rels", &rels),
    ]
    .into_iter()
    .chain(parts.iter().map(|(path, _, data)| (*path, data.as_str())));
    for (path, xml) in files {
        let raw = xml.as_bytes();
        let mut crc = Crc::new();
        crc.update(raw);
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(raw).map_err(|e| e.to_string())?;
        let compressed = encoder.finish().map_err(|e| e.to_string())?;
        let offset = zip.len() as u32;
        // 两种记录共用 version、flags、method、DOS 日期、CRC、长度、文件名与扩展长度。
        let mut fields = Vec::new();
        for x in [20u16, 0, 8, 0, 33] {
            fields.extend(x.to_le_bytes());
        }
        for x in [crc.sum(), compressed.len() as u32, raw.len() as u32] {
            fields.extend(x.to_le_bytes());
        }
        fields.extend((path.len() as u16).to_le_bytes());
        fields.extend([0; 2]);
        zip.extend(b"PK\x03\x04");
        zip.extend(&fields);
        zip.extend(path.as_bytes());
        zip.extend(compressed);
        directory.extend(b"PK\x01\x02\x14\0");
        directory.extend(&fields);
        directory.extend([0; 10]);
        directory.extend(offset.to_le_bytes());
        directory.extend(path.as_bytes());
    }
    let start = zip.len() as u32;
    let size = directory.len() as u32;
    let count = (parts.len() + 2) as u16;
    zip.extend(directory);
    zip.extend(b"PK\x05\x06\0\0\0\0");
    zip.extend(count.to_le_bytes().repeat(2));
    zip.extend(size.to_le_bytes());
    zip.extend(start.to_le_bytes());
    zip.extend([0; 2]);
    Ok(zip)
}

fn relationships(links: &[(&str, &str)]) -> String {
    let mut xml = format!(
        r#"{XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#
    );
    for (i, (kind, target)) in links.iter().enumerate() {
        let _ = write!(
            xml,
            r#"<Relationship Id="rId{}" Type="{REL}/{kind}" Target="{target}"/>"#,
            i + 1
        );
    }
    xml + "</Relationships>"
}

fn word(text: &str) -> Result<Vec<u8>, String> {
    let mut body = format!(
        r#"{XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#
    );
    if text.lines().count() > 5000 {
        return Err("文档段落过多，请拆分。".into());
    }
    for line in text.lines() {
        let (content, style) = if let Some(title) = line.strip_prefix("# ") {
            (
                title,
                r#"<w:b/><w:color w:val="19334D"/><w:sz w:val="36"/>"#,
            )
        } else if let Some(heading) = line.strip_prefix("## ") {
            (
                heading,
                r#"<w:b/><w:color w:val="166861"/><w:sz w:val="27"/>"#,
            )
        } else {
            (line, r#"<w:sz w:val="22"/>"#)
        };
        let _ = write!(
            body,
            r#"<w:p><w:pPr><w:spacing w:after="140" w:line="340" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="微软雅黑"/>{style}</w:rPr><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#,
            escape(content)
        );
    }
    body.push_str(r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1200" w:right="1350" w:bottom="1200" w:left="1350" w:header="600" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>"#);
    package(
        "word/document.xml",
        &[("word/document.xml", "wordprocessingml.document.main", body)],
    )
}

fn workbook(value: &Value) -> Result<(Vec<u8>, String), String> {
    let rows = value
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 5000)
        .ok_or("Excel 请提供 rows 二维数组，首行为表头，最多 5000 行。")?;
    let width = rows[0].as_array().map_or(0, Vec::len);
    if width == 0 || width > 26 || width * rows.len() > 50_000 {
        return Err("请提供 1 至 26 列，最多 50000 个单元格。".into());
    }
    let mut data = String::new();
    let mut preview = String::new();
    let mut lengths = vec![12usize; width];
    let mut total = 0;
    for (r, row) in rows.iter().enumerate() {
        let cells = row
            .as_array()
            .filter(|a| a.len() == width)
            .ok_or_else(|| format!("第 {} 行应有 {width} 列。", r + 1))?;
        let _ = write!(data, r#"<row r="{}">"#, r + 1);
        for (c, cell) in cells.iter().enumerate() {
            let display = match cell {
                Value::Null => String::new(),
                Value::String(s) => s.clone(),
                Value::Number(_) | Value::Bool(_) => cell.to_string(),
                _ => return Err("Excel 单元格只接受文本、数字、布尔值或空值。".into()),
            };
            total += display.len();
            if total > LIMIT || display.encode_utf16().count() > 32767 {
                return Err("表格或单元格过长，请拆分后保存。".into());
            }
            if r < 6 {
                if c > 0 {
                    preview.push('\t');
                }
                preview.push_str(&display);
            }
            lengths[c] = lengths[c]
                .max(
                    3 + display
                        .chars()
                        .map(|ch| if ch.is_ascii() { 1 } else { 2 })
                        .sum::<usize>(),
                )
                .min(52);
            let address = format!("{}{}", char::from(b'A' + c as u8), r + 1);
            let style = usize::from(r == 0);
            // 用户粘贴的公式样文本必须作为字面量。长编号保留所有数位。
            match cell {
                Value::Number(_) if display.len() <= 15 => {
                    let _ = write!(data, r#"<c r="{address}" s="{style}"><v>{display}</v></c>"#);
                }
                Value::Bool(b) => {
                    let _ = write!(
                        data,
                        r#"<c r="{address}" s="{style}" t="b"><v>{}</v></c>"#,
                        u8::from(*b)
                    );
                }
                _ => {
                    let _ = write!(
                        data,
                        r#"<c r="{address}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
                        escape(&display)
                    );
                }
            }
        }
        if r < 6 {
            preview.push('\n');
        }
        data.push_str("</row>");
    }
    if total == 0 {
        return Err("表格不能为空。".into());
    }
    let mut cols = String::new();
    for (i, length) in lengths.iter().enumerate() {
        let n = i + 1;
        let _ = write!(
            cols,
            r#"<col min="{n}" max="{n}" width="{length}" customWidth="1"/>"#
        );
    }
    let last = format!("{}{}", char::from(b'A' + width as u8 - 1), rows.len());
    let sheet = format!(
        r#"{XML}<worksheet xmlns="{SHEET}"><dimension ref="A1:{last}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>{cols}</cols><sheetData>{data}</sheetData><autoFilter ref="A1:{last}"/></worksheet>"#
    );
    let book = format!(
        r#"{XML}<workbook xmlns="{SHEET}" xmlns:r="{REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#
    );
    let styles = format!(
        r#"{XML}<styleSheet xmlns="{SHEET}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF166861"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#
    );
    let links = relationships(&[
        ("worksheet", "worksheets/sheet1.xml"),
        ("styles", "styles.xml"),
    ]);
    let bytes = package(
        "xl/workbook.xml",
        &[
            ("xl/workbook.xml", "spreadsheetml.sheet.main", book),
            ("xl/_rels/workbook.xml.rels", "", links),
            ("xl/worksheets/sheet1.xml", "spreadsheetml.worksheet", sheet),
            ("xl/styles.xml", "spreadsheetml.styles", styles),
        ],
    )?;
    Ok((
        bytes,
        super::diff_cap(&format!("{} 行 × {width} 列\n{preview}", rows.len())),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::chat::{chat_approve, exec_tool, tools_spec};
    use serde_json::json;
    use std::{cell::Cell, fs};

    fn word_demo() -> Value {
        json!({"name":"会议纪要.docx","text":"# 项目周会\n## 待办事项\n测试 & 验收 <demo>\n请在周五前完成。"})
    }
    fn sheet_demo() -> Value {
        json!({"name":"跟进表.xlsx","rows":[["项目","数量","完成","编号"],["测试 & 验收",12,true,"0001"],["=2+3",2.5,false,"0012"]]})
    }

    #[test]
    fn smart_creates_two_real_files_without_approvals_and_never_overwrites() {
        assert!(!tools_spec(false, true)
            .to_string()
            .contains("create_document"));
        assert!(tools_spec(true, true)
            .to_string()
            .contains("create_document"));
        crate::testsandbox::with_sandbox("demo-office", &[], |root| {
            let ws = root.to_str().unwrap();
            let out = root.join("助手成果");
            let call = |args: Value| {
                exec_tool(
                    "create_document",
                    &args.to_string(),
                    "demo-office",
                    Some(ws),
                    "smart",
                    "",
                    false,
                    &|event| {
                        assert_eq!(event["phase"], "result", "{event}");
                        assert!(event["bytes"].as_u64().unwrap() > 400);
                    },
                )
            };
            assert!(call(word_demo()).contains("会议纪要.docx"));
            assert!(call(sheet_demo()).contains("跟进表.xlsx"));
            let original = out.join("会议纪要.docx");
            let original_bytes = fs::read(&original).unwrap();
            assert!(original_bytes.starts_with(b"PK\x03\x04"));
            assert!(fs::read(out.join("跟进表.xlsx"))
                .unwrap()
                .starts_with(b"PK\x03\x04"));
            let mut another = word_demo();
            another["text"] = json!("第二份");
            assert!(call(another).contains("会议纪要 (2).docx"));
            assert_eq!(fs::read(&original).unwrap(), original_bytes);
            assert_eq!(fs::read_dir(&out).unwrap().count(), 3);
        });
    }

    #[test]
    fn strict_creation_and_smart_overwrite_shell_and_configuration_still_require_consent() {
        crate::testsandbox::with_sandbox("demo-consent", &[], |root| {
            let existing = root.join("demo.txt");
            fs::write(&existing, "demo").unwrap();
            for (tool, mode, args) in [
                ("create_document", "ask", word_demo()),
                ("create_document", "unknown", word_demo()),
                (
                    "write_file",
                    "smart",
                    json!({"path":"demo.txt", "content":"changed"}),
                ),
                (
                    "write_file",
                    "smart",
                    json!({"path":"demo.sh", "content":"demo"}),
                ),
                (
                    "write_file",
                    "unknown",
                    json!({"path":"demo.txt", "content":"changed"}),
                ),
                (
                    "edit_file",
                    "smart",
                    json!({"path":"demo.txt", "old_string":"demo", "new_string":"changed"}),
                ),
                ("run_command", "smart", json!({"command":"echo demo"})),
                ("run_command", "auto", json!({"command":"echo demo"})),
                (
                    "uking_action",
                    "smart",
                    json!({"action_id":"runtime.aitool.install","input":{"tool_id":"demo","confirm":true}}),
                ),
            ] {
                let approvals = Cell::new(0);
                let result = exec_tool(
                    tool,
                    &args.to_string(),
                    "demo-consent",
                    root.to_str(),
                    mode,
                    "",
                    false,
                    &|event| {
                        if event["kind"] == "approval" {
                            approvals.set(approvals.get() + 1);
                            assert_eq!(event["tool"], tool);
                            chat_approve(event["id"].as_str().unwrap().to_owned(), false).unwrap();
                        }
                    },
                );
                assert_eq!(approvals.get(), 1, "{tool}/{mode}: {result}");
            }
            assert_eq!(fs::read_to_string(existing).unwrap(), "demo");
            assert!(!root.join("demo.sh").exists());
            assert!(!root.join("助手成果").exists());
        });
    }

    #[test]
    fn rejects_invalid_names_format_and_malformed_tables() {
        for name in [
            "../demo.txt",
            "/demo.txt",
            "sub/demo.md",
            "sub\\demo.docx",
            "demo.cmd",
            "demo.ps1",
            ".docx",
            "example.txt:demo.md",
            ".hidden.txt",
        ] {
            assert!(
                render(&json!({"name":name,"text":"demo"})).is_err(),
                "{name}"
            );
        }
        for rows in [
            json!([]),
            json!([[]]),
            json!([["one"], [1, 2]]),
            json!([[{}]]),
            json!([["x".repeat(32768)]]),
        ] {
            assert!(render(&json!({"name":"demo.xlsx","rows":rows})).is_err());
        }
        assert!(render(&json!({"name":"demo.docx","text":"   "})).is_err());
        assert!(render(&json!({"name":"demo.md","text":"x".repeat(LIMIT+1)})).is_err());
        assert_eq!(
            render(&json!({"name":"demo.md","text":"# 测试"}))
                .unwrap()
                .bytes,
            "# 测试".as_bytes()
        );
        assert_eq!(escape("A&B <表>\0"), "A&amp;B &lt;表&gt;");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_output_folder_symlink() {
        crate::testsandbox::with_sandbox("demo-office-links", &["ws", "outside"], |root| {
            let ws = root.join("ws");
            let outside = root.join("outside");
            std::os::unix::fs::symlink(&outside, ws.join("助手成果")).unwrap();
            let result = exec_tool(
                "create_document",
                &word_demo().to_string(),
                "demo-links",
                ws.to_str(),
                "smart",
                "",
                false,
                &|event| assert_eq!(event["phase"], "error", "{event}"),
            );
            assert!(!result.contains("已保存"));
            assert_eq!(fs::read_dir(outside).unwrap().count(), 0);
        });
    }

    /// 给独立阅读器做互操作检查。调用方提供一个不存在的临时目录，绝不覆盖。
    #[test]
    #[ignore = "设置 UKING_OFFICE_DEMO_DIR 后运行，供独立阅读器验收"]
    fn export_office_examples_for_external_readers() {
        let dest = std::path::PathBuf::from(std::env::var_os("UKING_OFFICE_DEMO_DIR").unwrap());
        fs::create_dir(&dest).unwrap();
        for args in [word_demo(), sheet_demo()] {
            let doc = render(&args).unwrap();
            fs::write(dest.join(doc.name), doc.bytes).unwrap();
        }
    }
}
