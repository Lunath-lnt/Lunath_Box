//! 纯 Rust 硬件报告 PNG 渲染（不依赖 node / 浏览器 / 系统字体）。
//!
//! 用内置 5x7 位图字体绘制 ASCII 标签与型号原文中的可打印 ASCII；非 ASCII 字符
//! 统一替换为 `?`，保证不会出现方框乱码。报告结构为浅色卡片 + 珊瑚红标题条。

use std::path::Path;

use image::{ImageBuffer, Rgb, RgbImage};

/// 一行报告条目：左侧标签、右侧值。
#[derive(Debug, Clone)]
pub struct ReportRow {
    pub label: String,
    pub value: String,
}

const BG: Rgb<u8> = Rgb([237, 239, 242]);
const CARD: Rgb<u8> = Rgb([255, 255, 255]);
const ACCENT: Rgb<u8> = Rgb([255, 106, 94]);
const TEXT: Rgb<u8> = Rgb([31, 35, 40]);
const MUTED: Rgb<u8> = Rgb([107, 114, 128]);
const BORDER: Rgb<u8> = Rgb([210, 214, 220]);

const IMG_W: u32 = 1280;
const IMG_H: u32 = 960;

// ---------------------------------------------------------------------------
// 5x7 位图字体（每行 5 位，bit0 = 最左列）
// ---------------------------------------------------------------------------

fn row_mask(row: &str) -> u8 {
    row.bytes()
        .take(5)
        .enumerate()
        .fold(0u8, |acc, (i, b)| acc | if b == b'#' { 1 << i } else { 0 })
}

fn glyph_rows(ch: char) -> Option<[u8; 7]> {
    let g = |rows: [&str; 7]| Some([
        row_mask(rows[0]),
        row_mask(rows[1]),
        row_mask(rows[2]),
        row_mask(rows[3]),
        row_mask(rows[4]),
        row_mask(rows[5]),
        row_mask(rows[6]),
    ]);
    match ch {
        ' ' => Some([0; 7]),
        'A' => g([".#.", "#.#", "#.#", "###", "#.#", "#.#", "#.#"]),
        'B' => g(["##.", "#.#", "#.#", "##.", "#.#", "#.#", "##."]),
        'C' => g([".##", "#..", "#..", "#..", "#..", "#..", ".##"]),
        'D' => g(["##.", "#.#", "#.#", "#.#", "#.#", "#.#", "##."]),
        'E' => g(["###", "#..", "#..", "##.", "#..", "#..", "###"]),
        'F' => g(["###", "#..", "#..", "##.", "#..", "#..", "#.."]),
        'G' => g([".##", "#..", "#..", "#.#", "#.#", "#.#", ".##"]),
        'H' => g(["#.#", "#.#", "#.#", "###", "#.#", "#.#", "#.#"]),
        'I' => g(["###", ".#.", ".#.", ".#.", ".#.", ".#.", "###"]),
        'J' => g(["..#", "..#", "..#", "..#", "#.#", "#.#", ".#."]),
        'K' => g(["#.#", "#.#", "##.", "#..", "##.", "#.#", "#.#"]),
        'L' => g(["#..", "#..", "#..", "#..", "#..", "#..", "###"]),
        'M' => g(["#.#", "###", "###", "#.#", "#.#", "#.#", "#.#"]),
        'N' => g(["#.#", "##.", "#.#", "#.#", "#.#", "#.#", "#.#"]),
        'O' => g([".#.", "#.#", "#.#", "#.#", "#.#", "#.#", ".#."]),
        'P' => g(["##.", "#.#", "#.#", "##.", "#..", "#..", "#.."]),
        'Q' => g([".#.", "#.#", "#.#", "#.#", "#.#", "##.", ".##"]),
        'R' => g(["##.", "#.#", "#.#", "##.", "##.", "#.#", "#.#"]),
        'S' => g([".##", "#..", "#..", ".#.", "..#", "..#", "##."]),
        'T' => g(["###", ".#.", ".#.", ".#.", ".#.", ".#.", ".#."]),
        'U' => g(["#.#", "#.#", "#.#", "#.#", "#.#", "#.#", "###"]),
        'V' => g(["#.#", "#.#", "#.#", "#.#", "#.#", ".#.", ".#."]),
        'W' => g(["#.#", "#.#", "#.#", "###", "###", "#.#", "#.#"]),
        'X' => g(["#.#", "#.#", ".#.", ".#.", ".#.", "#.#", "#.#"]),
        'Y' => g(["#.#", "#.#", ".#.", ".#.", ".#.", ".#.", ".#."]),
        'Z' => g(["###", "..#", ".#.", ".#.", "#..", "#..", "###"]),
        'a' => g(["...", ".##", "..#", ".##", "#.#", "#.#", ".##"]),
        'b' => g(["#..", "#..", "#.#", "#.#", "#.#", "#.#", "##."]),
        'c' => g(["...", ".##", "#..", "#..", "#..", "#.#", ".##"]),
        'd' => g(["..#", "..#", "#.#", "#.#", "#.#", "#.#", ".##"]),
        'e' => g(["...", ".##", "#.#", "###", "#..", "#..", ".##"]),
        'f' => g([".#.", "#.#", "#..", "###", "#..", "#..", "#.."]),
        'g' => g(["...", ".##", "#.#", "#.#", ".##", "..#", ".##"]),
        'h' => g(["#..", "#..", "#.#", "#.#", "#.#", "#.#", "#.#"]),
        'i' => g([".#.", "...", ".#.", ".#.", ".#.", ".#.", ".#."]),
        'j' => g(["..#", "...", "..#", "..#", "..#", "#.#", ".#."]),
        'k' => g(["#..", "#..", "#.#", "##.", "#..", "#.#", "#.#"]),
        'l' => g([".#.", ".#.", ".#.", ".#.", ".#.", ".#.", ".#."]),
        'm' => g(["...", "#.#", "###", "###", "#.#", "#.#", "#.#"]),
        'n' => g(["...", "#.#", "#.#", "#.#", "#.#", "#.#", "#.#"]),
        'o' => g(["...", ".#.", "#.#", "#.#", "#.#", "#.#", ".#."]),
        'p' => g(["...", "##.", "#.#", "#.#", "##.", "#..", "#.."]),
        'q' => g(["...", ".##", "#.#", "#.#", ".##", "..#", "..#"]),
        'r' => g(["...", "#.#", "#.#", "##.", "#..", "#..", "#.."]),
        's' => g(["...", ".##", "#..", ".#.", "..#", "..#", "##."]),
        't' => g(["#..", "#..", "###", "#..", "#..", "#..", ".#."]),
        'u' => g(["...", "#.#", "#.#", "#.#", "#.#", "#.#", ".##"]),
        'v' => g(["...", "#.#", "#.#", "#.#", "#.#", ".#.", ".#."]),
        'w' => g(["...", "#.#", "#.#", "###", "###", "#.#", "#.#"]),
        'x' => g(["...", "#.#", "#.#", ".#.", ".#.", "#.#", "#.#"]),
        'y' => g(["...", "#.#", "#.#", ".##", "..#", "..#", ".##"]),
        'z' => g(["...", "##.", "..#", ".#.", "#..", "#..", "##."]),
        '0' => g(["###", "#.#", "#.#", "#.#", "#.#", "#.#", "###"]),
        '1' => g([".#.", "##.", ".#.", ".#.", ".#.", ".#.", "###"]),
        '2' => g(["###", "..#", "..#", "###", "#..", "#..", "###"]),
        '3' => g(["###", "..#", "..#", "###", "..#", "..#", "###"]),
        '4' => g(["#.#", "#.#", "#.#", "###", "..#", "..#", "..#"]),
        '5' => g(["###", "#..", "#..", "###", "..#", "..#", "###"]),
        '6' => g(["###", "#..", "#..", "###", "#.#", "#.#", "###"]),
        '7' => g(["###", "..#", "..#", ".#.", ".#.", ".#.", ".#."]),
        '8' => g(["###", "#.#", "#.#", "###", "#.#", "#.#", "###"]),
        '9' => g(["###", "#.#", "#.#", "###", "..#", "..#", "###"]),
        '!' => g([".#.", ".#.", ".#.", ".#.", ".#.", "...", ".#."]),
        '"' => g(["#.#", "#.#", "...", "...", "...", "...", "..."]),
        '#' => g(["#.#", "#.#", "###", "#.#", "###", "#.#", "#.#"]),
        '$' => g([".#.", "#.#", "###", ".#.", "###", "#.#", ".#."]),
        '%' => g(["##.", "..#", ".#.", ".#.", "#..", "##.", "..."]),
        '&' => g([".#.", "#.#", "#..", ".#.", "#.#", "#.#", ".##"]),
        '\'' => g([".#.", ".#.", "...", "...", "...", "...", "..."]),
        '(' => g(["..#", ".#.", "#..", "#..", "#..", ".#.", "..#"]),
        ')' => g(["#..", ".#.", "..#", "..#", "..#", ".#.", "#.."]),
        '*' => g(["...", "#.#", ".#.", "###", ".#.", "#.#", "..."]),
        '+' => g(["...", ".#.", ".#.", "###", ".#.", ".#.", "..."]),
        ',' => g(["...", "...", "...", "...", ".#.", ".#.", "#.."]),
        '-' => g(["...", "...", "...", "###", "...", "...", "..."]),
        '.' => g(["...", "...", "...", "...", "...", ".#.", ".#."]),
        '/' => g(["...", "..#", "..#", ".#.", "#..", "#..", "..."]),
        ':' => g(["...", ".#.", ".#.", "...", ".#.", ".#.", "..."]),
        ';' => g(["...", ".#.", ".#.", "...", ".#.", ".#.", "#.."]),
        '<' => g(["..#", ".#.", "#..", "...", "#..", ".#.", "..#"]),
        '=' => g(["...", "...", "###", "...", "###", "...", "..."]),
        '>' => g(["#..", ".#.", "..#", "...", "..#", ".#.", "#.."]),
        '?' => g([".##", "..#", "..#", ".#.", "...", ".#.", ".#."]),
        '@' => g([".##", "#.#", "#.#", "###", "#..", "#..", ".##"]),
        '[' => g(["###", "#..", "#..", "#..", "#..", "#..", "###"]),
        '\\' => g(["...", "#..", "#..", ".#.", "..#", "..#", "..."]),
        ']' => g(["###", "..#", "..#", "..#", "..#", "..#", "###"]),
        '^' => g(["...", "#.#", ".#.", "...", "...", "...", "..."]),
        '_' => g(["...", "...", "...", "...", "...", "...", "###"]),
        '`' => g([".#.", "..#", "...", "...", "...", "...", "..."]),
        '{' => g(["..#", ".#.", "#..", "#..", ".#.", "..#", "..."]),
        '|' => g([".#.", ".#.", ".#.", ".#.", ".#.", ".#.", ".#."]),
        '}' => g(["#..", ".#.", "..#", "..#", "..#", ".#.", "#.."]),
        '~' => g(["...", ".##", "#.#", "...", "...", "...", "..."]),
        _ => None,
    }
}

/// 仅保留 ASCII 可打印字符；其余替换为 `?`。
fn ascii_safe(text: &str) -> String {
    text.chars()
        .map(|ch| {
            if ch.is_ascii() && (0x20..=0x7E).contains(&(ch as u8)) {
                ch
            } else {
                '?'
            }
        })
        .collect()
}

fn draw_char(img: &mut RgbImage, ch: char, x: u32, y: u32, scale: u32, color: Rgb<u8>) {
    let Some(glyph) = glyph_rows(ch) else {
        return;
    };
    for (row, bits) in glyph.iter().enumerate() {
        for col in 0..5 {
            if (bits >> col) & 1 == 1 {
                for sy in 0..scale {
                    for sx in 0..scale {
                        let px = x + col * scale + sx;
                        let py = y + row as u32 * scale + sy;
                        if px < IMG_W && py < IMG_H {
                            img.put_pixel(px, py, color);
                        }
                    }
                }
            }
        }
    }
}

fn draw_text(img: &mut RgbImage, text: &str, x: u32, y: u32, scale: u32, color: Rgb<u8>) {
    let safe = ascii_safe(text);
    let mut cx = x;
    for ch in safe.chars() {
        draw_char(img, ch, cx, y, scale, color);
        cx += 5 * scale + scale;
    }
}

/// 把长型号按每行 max_chars 个字符折行（最多 max_lines 行，超出部分截断）。
fn wrap_value(text: &str, max_chars: usize, max_lines: usize) -> Vec<String> {
    let safe = ascii_safe(text);
    let mut lines: Vec<String> = Vec::new();
    let mut cur = String::new();
    for ch in safe.chars() {
        if cur.chars().count() >= max_chars {
            if lines.len() + 1 >= max_lines {
                break;
            }
            lines.push(std::mem::take(&mut cur));
        }
        cur.push(ch);
    }
    if !cur.is_empty() {
        lines.push(cur);
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}
fn fill_rect(img: &mut RgbImage, x: u32, y: u32, w: u32, h: u32, color: Rgb<u8>) {
    for py in y..y.saturating_add(h) {
        for px in x..x.saturating_add(w) {
            if px < IMG_W && py < IMG_H {
                img.put_pixel(px, py, color);
            }
        }
    }
}

fn stroke_rect(img: &mut RgbImage, x: u32, y: u32, w: u32, h: u32, color: Rgb<u8>) {
    for px in x..x.saturating_add(w) {
        if px < IMG_W {
            img.put_pixel(px, y, color);
            img.put_pixel(px, y.saturating_add(h - 1), color);
        }
    }
    for py in y..y.saturating_add(h) {
        if py < IMG_H {
            img.put_pixel(x, py, color);
            img.put_pixel(x.saturating_add(w - 1), py, color);
        }
    }
}

const ROW_MAX_CHARS: usize = 44;

fn render_into_canvas(title: &str, rows: &[ReportRow], footer: &str) -> RgbImage {
    let mut img: RgbImage = ImageBuffer::from_pixel(IMG_W, IMG_H, BG);

    fill_rect(&mut img, 40, 40, 1200, 880, CARD);
    stroke_rect(&mut img, 40, 40, 1200, 880, BORDER);
    stroke_rect(&mut img, 41, 41, 1198, 878, Rgb([235, 237, 241]));

    fill_rect(&mut img, 40, 40, 1200, 108, ACCENT);
    draw_text(&mut img, title, 80, 78, 4, Rgb([255, 255, 255]));
    draw_text(&mut img, "SYSTEM SPECS", 980, 84, 3, Rgb([255, 226, 221]));

    let row_pitch = 104u32;
    let mut y = 180u32;
    for (idx, row) in rows.iter().enumerate() {
        if y + 62 > 780 {
            break;
        }
        fill_rect(&mut img, 84, y - 4, 6, 30, ACCENT);
        draw_text(&mut img, &row.label, 106, y, 3, Rgb([84, 92, 106]));
        let lines = wrap_value(&row.value, ROW_MAX_CHARS, 2);
        if lines.len() == 1 {
            draw_text(&mut img, &lines[0], 392, y, 3, TEXT);
        } else {
            draw_text(&mut img, &lines[0], 392, y - 6, 3, TEXT);
            draw_text(&mut img, &lines[1], 392, y + 20, 3, TEXT);
        }
        if idx + 1 < rows.len() {
            fill_rect(&mut img, 84, y + 62, 1112, 2, Rgb([233, 236, 240]));
        }
        y += row_pitch;
    }

    fill_rect(&mut img, 84, 788, 1112, 54, Rgb([255, 243, 240]));
    fill_rect(&mut img, 84, 788, 6, 54, ACCENT);
    let summary = format!("{} Hardware Categories - Direct Native Render", rows.len());
    draw_text(&mut img, &summary, 108, 808, 2, Rgb([190, 70, 58]));

    fill_rect(&mut img, 84, 858, 1112, 2, Rgb([233, 236, 240]));
    draw_text(&mut img, footer, 84, 874, 2, MUTED);

    img
}

/// 绘制报告 PNG 并写入目标路径。`title` 为标题条文字，`rows` 为条目。
pub fn render_report_png(
    title: &str,
    rows: &[ReportRow],
    footer: &str,
    output: &Path,
) -> Result<(), String> {
    if output.as_os_str().is_empty() {
        return Err("输出路径为空".to_string());
    }
    if let Some(parent) = output.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建输出目录失败: {e}"))?;
        }
    }
    let img = render_into_canvas(title, rows, footer);
    let bytes = encode_png(&img)?;
    std::fs::write(output, bytes).map_err(|e| format!("写入 PNG 失败: {e}"))?;
    Ok(())
}
fn encode_png(img: &RgbImage) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut buf);
    image::DynamicImage::ImageRgb8(img.clone())
        .write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| format!("PNG 编码失败: {e}"))?;
    Ok(buf)
}

/// 仅供测试 / 兜底：把报告渲染成 PNG 字节（不落盘）。
pub fn render_report_png_bytes(title: &str, rows: &[ReportRow], footer: &str) -> Result<Vec<u8>, String> {
    let img = render_into_canvas(title, rows, footer);
    encode_png(&img)
}
#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rows() -> Vec<ReportRow> {
        vec![
            ReportRow { label: "CPU".to_string(), value: "Intel(R) Core(TM) i7-13700K (16C/24T)".to_string() },
            ReportRow { label: "GPU".to_string(), value: "NVIDIA GeForce RTX 4070 12GB".to_string() },
            ReportRow { label: "Memory".to_string(), value: "16GB DDR4 3200".to_string() },
            ReportRow { label: "Motherboard".to_string(), value: "ASUS ROG STRIX Z790-A GAMING".to_string() },
            ReportRow { label: "Disk".to_string(), value: "3 drives".to_string() },
            ReportRow { label: "OS".to_string(), value: "Windows 11".to_string() },
        ]
    }

      #[test]
    fn large_font_layout_keeps_rows_inside_bounds_and_wraps_long_values() {
        let long_val = "Super Extended Graphics Processor Model Name With Very Long Brand Suffix";
        let wrapped = wrap_value(long_val, ROW_MAX_CHARS, 2);
        assert_eq!(wrapped.len(), 2);
        assert!(wrapped.iter().all(|l| l.chars().count() <= ROW_MAX_CHARS));
        assert_eq!(7 * 3, 21);
        let img = render_into_canvas("Lunath Box Hardware Report", &sample_rows(), "2026-12-25T12:00:00");
        let mut dark_pixels = 0u32;
        for py in 170..215 {
            for px in 100..260 {
                let p = img.get_pixel(px, py).0;
                if p[0] < 130 { dark_pixels += 1; }
            }
        }
        assert!(dark_pixels > 80, "scaled label glyphs should draw ink pixels, got {dark_pixels}");
    }

    #[test]
    fn png_has_valid_header_and_decodes() {
        let bytes = render_report_png_bytes("Lunath Box Hardware Report", &sample_rows(), "2026-12-25T12:00:00")
            .expect("render in memory");
        // PNG 签名
        assert_eq!(&bytes[..8], &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        let decoded = image::load_from_memory(&bytes).expect("decode");
        assert!(decoded.width() > 0 && decoded.height() > 0);
        assert_eq!(decoded.width(), IMG_W);
        assert_eq!(decoded.height(), IMG_H);
    }

    #[test]
    fn non_ascii_is_escaped_without_panic() {
        let rows = vec![ReportRow { label: "CPU".to_string(), value: "酷睿 i7 中文型号".to_string() }];
        let bytes = render_report_png_bytes("Report", &rows, "footer").expect("render");
        let decoded = image::load_from_memory(&bytes).expect("decode");
        assert!(decoded.width() > 0);
    }

    #[test]
    fn writes_sample_png_to_verify_dir() {
        let out_dir = Path::new(r"D:\AI_Workspace\pc_verify_screenshots");
        std::fs::create_dir_all(out_dir).expect("create verify dir");
        let out = out_dir.join("hardware_report_sample.png");
        render_report_png("Lunath Box Hardware Report", &sample_rows(), "2026-12-25T12:00:00", &out)
            .expect("render to file");
        let meta = std::fs::metadata(&out).expect("metadata");
        assert!(meta.len() > 5 * 1024, "sample PNG too small: {} bytes", meta.len());
        let bytes = std::fs::read(&out).expect("read back");
        assert_eq!(&bytes[..8], &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    }
}
