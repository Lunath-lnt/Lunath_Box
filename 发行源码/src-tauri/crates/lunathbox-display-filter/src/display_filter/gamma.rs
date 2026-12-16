// 自 display_filter.rs 拆出：Gamma 计算、CSS 预览与 ICC 解析/生成

use super::*;

// ─── Gamma calculation (复用，用于导出 ICC 和 CSS 预览) ───

fn kelvin_to_rgb_multipliers(temperature: i32) -> (f64, f64, f64) {
    // 6500K (D65) is the standard white point — should produce no tint.
    // Without this early return the formula below gives green≈0.997, blue≈0.981
    // at 6500K, which makes the "Normal" preset visibly brighter/warmer than no filter.
    if temperature == 6500 {
        return (1.0, 1.0, 1.0);
    }
    let temp = temperature as f64 / 100.0;
    let red = if temp <= 66.0 {
        1.0
    } else {
        let r = temp - 60.0;
        (329.698727446 * r.powf(-0.1332047592) / 255.0).clamp(0.0, 1.0)
    };
    let green = if temp <= 66.0 {
        ((99.4708025861 * temp.ln() - 161.1195681661) / 255.0).clamp(0.0, 1.0)
    } else {
        let g = temp - 60.0;
        (288.1221695283 * g.powf(-0.0755148492) / 255.0).clamp(0.0, 1.0)
    };
    let blue = if temp >= 66.0 {
        1.0
    } else if temp <= 19.0 {
        0.0
    } else {
        let b = temp - 10.0;
        ((138.5177312231 * b.ln() - 305.0447927307) / 255.0).clamp(0.0, 1.0)
    };
    (red, green, blue)
}

fn apply_gamma_curve(input: f64, gamma: f64) -> f64 {
    input.powf(1.0 / gamma)
}

fn apply_s_curve(input: f64, strength: f64) -> f64 {
    let strength = strength.clamp(-0.5, 0.5);
    let x = input - 0.5;
    (0.5 + x * (1.0 + strength * (1.0 - 4.0 * x * x))).clamp(0.0, 1.0)
}

pub(crate) fn build_gamma_ramp(
    temperature: i32,
    brightness: i32,
    contrast: i32,
    saturation: i32,
    mode: FilterMode,
    custom_gamma: Option<(f64, f64, f64)>,
) -> [[u16; 256]; 3] {
    let (r_temp_mult, g_temp_mult, b_temp_mult) = kelvin_to_rgb_multipliers(temperature);
    let brightness_factor = brightness as f64 / 100.0;
    let contrast_factor = contrast as f64 / 100.0;
    let sat_factor = saturation as f64 / 100.0;

    let (gamma, s_curve_strength, r_boost, g_boost, b_boost): (f64, f64, f64, f64, f64) = match mode
    {
        FilterMode::Normal => (1.0, 0.0, 1.0, 1.0, 1.0),
        FilterMode::Vivid => (0.95, 0.08, 1.02, 1.0, 1.03),
        FilterMode::Movie => (1.05, -0.05, 1.0, 0.98, 0.96),
        FilterMode::Highlight => (0.92, 0.05, 1.0, 1.0, 1.0),
        FilterMode::Soft => (1.08, -0.08, 0.98, 1.0, 1.02),
        FilterMode::Gaming => (0.96, 0.1, 1.0, 1.0, 1.02),
        FilterMode::Reading => (1.0, 0.0, 1.0, 0.99, 0.97),
        FilterMode::DeExposure => (0.96, -0.05, 1.0, 1.0, 1.0),
        FilterMode::ShadowBoost => (1.12, 0.03, 1.0, 1.0, 1.0),
        FilterMode::BenQ => (1.12, 0.08, 1.0, 1.0, 1.02),
    };

    let use_per_channel = custom_gamma.is_some() && (custom_gamma.unwrap().0 - 1.0).abs() > 0.001
        || (custom_gamma.unwrap_or((1.0, 1.0, 1.0)).1 - 1.0).abs() > 0.001
        || (custom_gamma.unwrap_or((1.0, 1.0, 1.0)).2 - 1.0).abs() > 0.001;

    let (r_gamma, g_gamma, b_gamma) = custom_gamma.unwrap_or((gamma, gamma, gamma));
    let mut ramp = [[0u16; 256]; 3];

    let [ramp_r, ramp_g, ramp_b] = &mut ramp;
    for (i, ((r_slot, g_slot), b_slot)) in ramp_r
        .iter_mut()
        .zip(ramp_g.iter_mut())
        .zip(ramp_b.iter_mut())
        .enumerate()
    {
        let input = i as f64 / 255.0;

        let (r_adj, g_adj, b_adj) = if use_per_channel {
            (
                apply_gamma_curve(input, r_gamma),
                apply_gamma_curve(input, g_gamma),
                apply_gamma_curve(input, b_gamma),
            )
        } else {
            let adj = apply_gamma_curve(input, gamma);
            (adj, adj, adj)
        };

        let r_adj = apply_s_curve(r_adj, s_curve_strength);
        let g_adj = apply_s_curve(g_adj, s_curve_strength);
        let b_adj = apply_s_curve(b_adj, s_curve_strength);

        let r_adj = ((r_adj - 0.5) * contrast_factor + 0.5) * brightness_factor;
        let g_adj = ((g_adj - 0.5) * contrast_factor + 0.5) * brightness_factor;
        let b_adj = ((b_adj - 0.5) * contrast_factor + 0.5) * brightness_factor;

        let r_base = r_adj.clamp(0.0, 1.0) * 65535.0;
        let g_base = g_adj.clamp(0.0, 1.0) * 65535.0;
        let b_base = b_adj.clamp(0.0, 1.0) * 65535.0;

        let r_final = (r_base * r_temp_mult * r_boost).min(65535.0);
        let g_final = (g_base * g_temp_mult * g_boost).min(65535.0);
        let b_final = (b_base * b_temp_mult * b_boost).min(65535.0);

        let r_luma = 0.299 * r_final;
        let g_luma = 0.587 * g_final;
        let b_luma = 0.114 * b_final;
        let luma = r_luma + g_luma + b_luma;

        let r_out = if (sat_factor - 1.0).abs() > 0.001 {
            luma + (r_final - luma) * sat_factor
        } else {
            r_final
        };
        let g_out = if (sat_factor - 1.0).abs() > 0.001 {
            luma + (g_final - luma) * sat_factor
        } else {
            g_final
        };
        let b_out = if (sat_factor - 1.0).abs() > 0.001 {
            luma + (b_final - luma) * sat_factor
        } else {
            b_final
        };

        *r_slot = r_out.clamp(0.0, 65535.0) as u16;
        *g_slot = g_out.clamp(0.0, 65535.0) as u16;
        *b_slot = b_out.clamp(0.0, 65535.0) as u16;
    }

    // Monotonic constraint
    for channel in &mut ramp {
        for i in 1..256 {
            if channel[i] < channel[i - 1] {
                channel[i] = channel[i - 1];
            }
        }
    }
    ramp[0][0] = 0;
    ramp[1][0] = 0;
    ramp[2][0] = 0;
    ramp[0][255] = 65535;
    ramp[1][255] = 65535;
    ramp[2][255] = 65535;
    ramp
}

// ─── ICC preview (CSS filter approximation, 复用) ───

pub(crate) fn compute_icc_preview(ramp: &[[u16; 256]; 3]) -> (String, Option<String>, Option<f64>) {
    let mut ch_brightness = [1.0f64; 3];
    for c in 0..3 {
        let mut sum = 0.0;
        let mut count = 0u32;
        for i in 32..224 {
            let identity = (i as u32 * 256) as u16;
            if identity > 0 {
                sum += ramp[c][i as usize] as f64 / identity as f64;
                count += 1;
            }
        }
        if count > 0 {
            ch_brightness[c] = sum / count as f64;
        }
    }
    let avg_brightness = (ch_brightness[0] + ch_brightness[1] + ch_brightness[2]) / 3.0;
    if (avg_brightness - 1.0).abs() < 0.015
        && (ch_brightness[0] - ch_brightness[1]).abs() < 0.015
        && (ch_brightness[1] - ch_brightness[2]).abs() < 0.015
    {
        return (String::new(), None, None);
    }

    let mut filters: Vec<String> = Vec::new();
    if (avg_brightness - 1.0).abs() > 0.01 {
        filters.push(format!("brightness({:.3})", avg_brightness.clamp(0.3, 2.5)));
    }
    let filter_str = filters.join(" ");

    let drift_r = ch_brightness[0] - avg_brightness;
    let drift_g = ch_brightness[1] - avg_brightness;
    let drift_b = ch_brightness[2] - avg_brightness;
    let max_drift = drift_r.abs().max(drift_g.abs()).max(drift_b.abs());

    if max_drift > 0.02 {
        let r = ((0.5 + drift_r * 3.0).clamp(0.0, 1.0) * 255.0) as u8;
        let g = ((0.5 + drift_g * 3.0).clamp(0.0, 1.0) * 255.0) as u8;
        let b = ((0.5 + drift_b * 3.0).clamp(0.0, 1.0) * 255.0) as u8;
        let opacity = (max_drift * 1.5).min(0.4);
        (
            filter_str,
            Some(format!("#{:02X}{:02X}{:02X}", r, g, b)),
            Some(opacity),
        )
    } else {
        (filter_str, None, None)
    }
}

/// 从 ICC gamma ramp 反推近似显示参数（温度/亮度/对比度/饱和度/gamma）。
/// 用于让右侧「当前设置」面板显示真实生效的数值，而不是预设卡片的硬编码参数。
/// 返回 (temperature, brightness, contrast, saturation, gamma, s_curve, r_boost, g_boost, b_boost)。
pub(crate) fn derive_params_from_icc_ramp(
    ramp: &[[u16; 256]; 3],
) -> (i32, i32, i32, i32, f64, f64, f64, f64, f64) {
    // 每通道平均增益（32..224 区间，与 compute_icc_preview 一致）
    let mut ch_brightness = [1.0f64; 3];
    for c in 0..3 {
        let mut sum = 0.0;
        let mut count = 0u32;
        for i in 32..224 {
            let identity = (i as u32 * 256) as u16;
            if identity > 0 {
                sum += ramp[c][i as usize] as f64 / identity as f64;
                count += 1;
            }
        }
        if count > 0 {
            ch_brightness[c] = sum / count as f64;
        }
    }
    let avg_brightness = (ch_brightness[0] + ch_brightness[1] + ch_brightness[2]) / 3.0;

    // 亮度 = 平均增益 × 100
    let brightness = (avg_brightness * 100.0).round().clamp(50.0, 150.0) as i32;

    // 饱和度 = 各通道相对平均的偏移程度（偏移越大越饱和）
    let spread = (ch_brightness[0] - avg_brightness)
        .abs()
        .max((ch_brightness[1] - avg_brightness).abs())
        .max((ch_brightness[2] - avg_brightness).abs());
    let saturation = (100.0 + spread * 120.0).round().clamp(50.0, 150.0) as i32;

    // 色温：红/蓝通道相对强弱 → 偏暖(红强)温度低，偏冷(蓝强)温度高
    let red_blue_ratio = if ch_brightness[2] > 0.001 {
        ch_brightness[0] / ch_brightness[2]
    } else {
        1.0
    };
    let temperature = (6500.0 - (red_blue_ratio - 1.0) * 2500.0)
        .round()
        .clamp(1000.0, 10000.0) as i32;

    // 对比度：暗部(32..96)与亮部(160..224)增益之比，比值越大对比度越高
    let mut dark_sum = 0.0;
    let mut dark_count = 0u32;
    let mut light_sum = 0.0;
    let mut light_count = 0u32;
    for chan in ramp.iter().take(3) {
        for i in 32..96 {
            let identity = (i as u32 * 256) as u16;
            if identity > 0 {
                dark_sum += chan[i as usize] as f64 / identity as f64;
                dark_count += 1;
            }
        }
        for i in 160..224 {
            let identity = (i as u32 * 256) as u16;
            if identity > 0 {
                light_sum += chan[i as usize] as f64 / identity as f64;
                light_count += 1;
            }
        }
    }
    let dark_avg = if dark_count > 0 {
        dark_sum / dark_count as f64
    } else {
        1.0
    };
    let light_avg = if light_count > 0 {
        light_sum / light_count as f64
    } else {
        1.0
    };
    let contrast = (100.0 + (light_avg - dark_avg) * 120.0)
        .round()
        .clamp(50.0, 150.0) as i32;

    // gamma：用中间调(128)反推，output = input^(1/gamma) → gamma = ln(input)/ln(output)
    let input_mid: f64 = 128.0 / 255.0;
    let output_mid = ramp[0][128] as f64 / 65535.0;
    let gamma = if output_mid > 0.001 {
        (input_mid.ln() / output_mid.ln()).clamp(0.5, 2.0)
    } else {
        1.0
    };

    // S-Curve：暗部压暗 + 亮部提亮 的程度（相对于中性），与对比度方向一致
    // 用 暗部增益与 1 的偏差、亮部增益与 1 的偏差 平均来近似 S 曲线强度
    let dark_dev = 1.0 - dark_avg; // >0 表示暗部被压暗
    let light_dev = light_avg - 1.0; // >0 表示亮部被提亮
    let s_curve = ((dark_dev + light_dev) * 0.5).clamp(-0.5, 0.5);

    // RGB Boost：各通道增益相对平均的比值（>1 表示该通道被加强）
    let r_boost = if avg_brightness > 0.001 {
        ch_brightness[0] / avg_brightness
    } else {
        1.0
    };
    let g_boost = if avg_brightness > 0.001 {
        ch_brightness[1] / avg_brightness
    } else {
        1.0
    };
    let b_boost = if avg_brightness > 0.001 {
        ch_brightness[2] / avg_brightness
    } else {
        1.0
    };

    (
        temperature,
        brightness,
        contrast,
        saturation,
        gamma,
        s_curve,
        r_boost,
        g_boost,
        b_boost,
    )
}

// ─── ICC parsing (复用) ───

fn read_u32_be(data: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes([
        data[offset],
        data[offset + 1],
        data[offset + 2],
        data[offset + 3],
    ])
}
fn read_u16_be(data: &[u8], offset: usize) -> u16 {
    u16::from_be_bytes([data[offset], data[offset + 1]])
}

pub(crate) fn parse_icc_file(file_path: &str) -> Result<IccPreset, String> {
    let mut file = fs::File::open(file_path).map_err(|e| format!("无法打开文件: {}", e))?;
    let mut data = Vec::new();
    file.read_to_end(&mut data)
        .map_err(|e| format!("无法读取文件: {}", e))?;

    if data.len() < 132 {
        return Err("文件太小，不是有效的 ICC 文件".to_string());
    }
    if &data[36..40] != b"acsp" {
        return Err("不是有效的 ICC 文件（magic number 不正确）".to_string());
    }

    let profile_size = read_u32_be(&data, 0) as usize;
    if data.len() < profile_size {
        return Err("ICC 文件大小不匹配".to_string());
    }

    let tag_count = read_u32_be(&data, 128) as usize;
    if data.len() < 132 + tag_count * 12 {
        return Err("ICC 标签表损坏".to_string());
    }

    let mut vcgt_offset: Option<u32> = None;
    let mut r_trc_offset: Option<u32> = None;
    let mut g_trc_offset: Option<u32> = None;
    let mut b_trc_offset: Option<u32> = None;

    for i in 0..tag_count {
        let tag_start = 132 + i * 12;
        let tag_sig = &data[tag_start..tag_start + 4];
        let tag_offset = read_u32_be(&data, tag_start + 4);
        match tag_sig {
            b"vcgt" => vcgt_offset = Some(tag_offset),
            b"rTRC" => r_trc_offset = Some(tag_offset),
            b"gTRC" => g_trc_offset = Some(tag_offset),
            b"bTRC" => b_trc_offset = Some(tag_offset),
            _ => {}
        }
    }

    if r_trc_offset.is_none() {
        for i in 0..tag_count {
            let tag_start = 132 + i * 12;
            let tag_sig = &data[tag_start..tag_start + 4];
            if tag_sig == b"kTRC" {
                let offset = read_u32_be(&data, tag_start + 4);
                r_trc_offset = Some(offset);
                g_trc_offset = Some(offset);
                b_trc_offset = Some(offset);
                break;
            }
        }
    }

    fn read_s15fixed16(data: &[u8], offset: usize) -> f64 {
        i32::from_be_bytes([
            data[offset],
            data[offset + 1],
            data[offset + 2],
            data[offset + 3],
        ]) as f64
            / 65536.0
    }

    let parse_curve = |offset: u32| -> Result<[u16; 256], String> {
        let off = offset as usize;
        if off + 12 > data.len() {
            return Err("曲线数据偏移超出文件范围".to_string());
        }
        let curve_type = &data[off..off + 4];
        let mut ramp = [0u16; 256];

        if curve_type == b"curv" {
            let count = read_u32_be(&data, off + 8) as usize;
            if off + 12 + count * 2 > data.len() {
                return Err("曲线数据长度超出文件范围".to_string());
            }
            if count == 0 {
                for (i, v) in ramp.iter_mut().enumerate() {
                    *v = (i * 257) as u16;
                }
            } else if count == 1 {
                let gamma = read_u16_be(&data, off + 12) as f64 / 256.0;
                for (i, v) in ramp.iter_mut().enumerate() {
                    *v = ((i as f64 / 255.0).powf(gamma) * 65535.0).clamp(0.0, 65535.0) as u16;
                }
            } else {
                for (i, v) in ramp.iter_mut().enumerate() {
                    let src_idx = (i as f64 / 255.0 * (count - 1) as f64) as usize;
                    let frac = (i as f64 / 255.0 * (count - 1) as f64) - src_idx as f64;
                    let v0 = read_u16_be(&data, off + 12 + src_idx * 2);
                    let v1 = if src_idx + 1 < count {
                        read_u16_be(&data, off + 12 + (src_idx + 1) * 2)
                    } else {
                        v0
                    };
                    *v = (v0 as f64 + (v1 as f64 - v0 as f64) * frac) as u16;
                }
            }
        } else if curve_type == b"para" {
            if off + 16 > data.len() {
                return Err("参数化曲线数据不完整".to_string());
            }
            let func_type = read_u16_be(&data, off + 8);
            let params_offset = off + 12;
            for (i, v) in ramp.iter_mut().enumerate() {
                let x = i as f64 / 255.0;
                let y = match func_type {
                    0 => {
                        let g = read_s15fixed16(&data, params_offset);
                        x.powf(g)
                    }
                    1 => {
                        let g = read_s15fixed16(&data, params_offset);
                        let a = read_s15fixed16(&data, params_offset + 4);
                        let b = read_s15fixed16(&data, params_offset + 8);
                        let threshold = if a.abs() > 1e-10 { -b / a } else { 0.0 };
                        if x >= threshold {
                            (a * x + b).max(0.0).powf(g)
                        } else {
                            0.0
                        }
                    }
                    2 => {
                        let g = read_s15fixed16(&data, params_offset);
                        let a = read_s15fixed16(&data, params_offset + 4);
                        let b = read_s15fixed16(&data, params_offset + 8);
                        let c = read_s15fixed16(&data, params_offset + 12);
                        let threshold = if a.abs() > 1e-10 { -b / a } else { 0.0 };
                        if x >= threshold {
                            (a * x + b).max(0.0).powf(g) + c
                        } else {
                            c
                        }
                    }
                    3 => {
                        let g = read_s15fixed16(&data, params_offset);
                        let a = read_s15fixed16(&data, params_offset + 4);
                        let b = read_s15fixed16(&data, params_offset + 8);
                        let c = read_s15fixed16(&data, params_offset + 12);
                        let d = read_s15fixed16(&data, params_offset + 16);
                        if x >= d {
                            (a * x + b).max(0.0).powf(g) + c
                        } else {
                            c * x
                        }
                    }
                    4 => {
                        let g = read_s15fixed16(&data, params_offset);
                        let a = read_s15fixed16(&data, params_offset + 4);
                        let b = read_s15fixed16(&data, params_offset + 8);
                        let c = read_s15fixed16(&data, params_offset + 12);
                        let d = read_s15fixed16(&data, params_offset + 16);
                        let e = read_s15fixed16(&data, params_offset + 20);
                        let f = read_s15fixed16(&data, params_offset + 24);
                        if x >= d {
                            (a * x + b).max(0.0).powf(g) + e
                        } else {
                            c * x + f
                        }
                    }
                    _ => return Err(format!("不支持的参数化曲线函数类型: {}", func_type)),
                };
                *v = (y.clamp(0.0, 1.0) * 65535.0).clamp(0.0, 65535.0) as u16;
            }
        } else {
            return Err(format!(
                "不支持的曲线类型: {:?}（仅支持 'curv' 和 'para'）",
                std::str::from_utf8(curve_type).unwrap_or("?")
            ));
        }
        Ok(ramp)
    };

    let parse_vcgt = |offset: u32| -> Result<[[u16; 256]; 3], String> {
        let off = offset as usize;
        if off + 18 > data.len() {
            return Err("vcgt 数据不完整".to_string());
        }
        let formula_type = read_u32_be(&data, off + 8);
        if formula_type != 0 {
            return Err(format!("不支持的 vcgt 公式类型: {}", formula_type));
        }
        let channels = read_u16_be(&data, off + 12) as usize;
        let entries = read_u16_be(&data, off + 14) as usize;
        let entry_size = read_u16_be(&data, off + 16) as usize;
        if channels != 3 || entries != 256 || entry_size != 2 {
            return Err(format!(
                "不支持的 vcgt 格式: channels={}, entries={}, entry_size={}",
                channels, entries, entry_size
            ));
        }
        let data_start = off + 18;
        let data_end = data_start + channels * entries * entry_size;
        if data_end > data.len() {
            return Err("vcgt 数据超出文件范围".to_string());
        }
        let mut ramp = [[0u16; 256]; 3];
        for (ch, chan) in ramp.iter_mut().enumerate() {
            let ch_start = data_start + ch * entries * entry_size;
            for (i, v) in chan.iter_mut().enumerate().take(entries) {
                *v = read_u16_be(&data, ch_start + i * entry_size);
            }
        }
        Ok(ramp)
    };

    let ramp = if let Some(vcgt_off) = vcgt_offset {
        match parse_vcgt(vcgt_off) {
            Ok(vcgt_ramp) => {
                log::info!("Using vcgt tag for gamma ramp");
                vcgt_ramp
            }
            Err(e) => {
                log::warn!("vcgt 解析失败: {}，回退到 TRC 曲线", e);
                let r_ramp = parse_curve(r_trc_offset.ok_or("ICC 文件中未找到 rTRC 曲线")?)?;
                let g_ramp = parse_curve(g_trc_offset.ok_or("ICC 文件中未找到 gTRC 曲线")?)?;
                let b_ramp = parse_curve(b_trc_offset.ok_or("ICC 文件中未找到 bTRC 曲线")?)?;
                [r_ramp, g_ramp, b_ramp]
            }
        }
    } else {
        let r_ramp = parse_curve(r_trc_offset.ok_or("ICC 文件中未找到 rTRC 曲线")?)?;
        let g_ramp = parse_curve(g_trc_offset.ok_or("ICC 文件中未找到 gTRC 曲线")?)?;
        let b_ramp = parse_curve(b_trc_offset.ok_or("ICC 文件中未找到 bTRC 曲线")?)?;
        [r_ramp, g_ramp, b_ramp]
    };

    let name = Path::new(file_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("ICC Profile")
        .to_string();
    let description = format!("ICC 配置文件: {}", name);

    let id = format!("icc_{}", name);

    Ok(IccPreset {
        id,
        name,
        ramp: ramp.iter().map(|ch| ch.to_vec()).collect(),
        description,
    })
}

// ─── ICC profile generation (复用，用于导出) ───

fn push_u32_be(buf: &mut Vec<u8>, val: u32) {
    buf.extend_from_slice(&val.to_be_bytes());
}
fn push_u16_be(buf: &mut Vec<u8>, val: u16) {
    buf.extend_from_slice(&val.to_be_bytes());
}
fn push_s15fixed16(buf: &mut Vec<u8>, val: f64) {
    buf.extend_from_slice(&((val * 65536.0).round() as i32).to_be_bytes());
}
fn pad_to_4(buf: &mut Vec<u8>) {
    while buf.len() % 4 != 0 {
        buf.push(0);
    }
}

pub(crate) fn build_icc_profile(ramp: &[[u16; 256]; 3], description: &str) -> Vec<u8> {
    let mut blocks: Vec<([u8; 4], Vec<u8>)> = Vec::new();

    // desc
    {
        let mut d = Vec::new();
        d.extend_from_slice(b"desc");
        d.extend_from_slice(&[0u8; 4]);
        let desc_bytes = description.as_bytes();
        push_u32_be(&mut d, desc_bytes.len() as u32 + 1);
        d.extend_from_slice(desc_bytes);
        d.push(0);
        pad_to_4(&mut d);
        push_u32_be(&mut d, 0);
        push_u32_be(&mut d, 0);
        push_u16_be(&mut d, 2);
        d.push(0);
        d.extend_from_slice(&[0u8; 67]);
        blocks.push((*b"desc", d));
    }

    // cprt
    {
        let mut d = Vec::new();
        d.extend_from_slice(b"text");
        d.extend_from_slice(&[0u8; 4]);
        d.extend_from_slice(b"LunathBox Exported ICC Profile\0");
        pad_to_4(&mut d);
        blocks.push((*b"cprt", d));
    }

    // wtpt
    {
        let mut d = Vec::new();
        d.extend_from_slice(b"XYZ ");
        d.extend_from_slice(&[0u8; 4]);
        push_s15fixed16(&mut d, 0.9505);
        push_s15fixed16(&mut d, 1.0000);
        push_s15fixed16(&mut d, 1.0890);
        blocks.push((*b"wtpt", d));
    }

    // rXYZ/gXYZ/bXYZ
    {
        let colorants: [([u8; 4], f64, f64, f64); 3] = [
            (*b"rXYZ", 0.4360, 0.2225, 0.0139),
            (*b"gXYZ", 0.3851, 0.7169, 0.0971),
            (*b"bXYZ", 0.1431, 0.0606, 0.7141),
        ];
        for (sig, x, y, z) in colorants {
            let mut d = Vec::new();
            d.extend_from_slice(b"XYZ ");
            d.extend_from_slice(&[0u8; 4]);
            push_s15fixed16(&mut d, x);
            push_s15fixed16(&mut d, y);
            push_s15fixed16(&mut d, z);
            blocks.push((sig, d));
        }
    }

    // rTRC/gTRC/bTRC (identity)
    {
        let mut d = Vec::new();
        d.extend_from_slice(b"curv");
        d.extend_from_slice(&[0u8; 4]);
        push_u32_be(&mut d, 0);
        blocks.push((*b"rTRC", d.clone()));
        blocks.push((*b"gTRC", d.clone()));
        blocks.push((*b"bTRC", d));
    }

    // vcgt
    {
        let mut d = Vec::new();
        d.extend_from_slice(b"vcgt");
        d.extend_from_slice(&[0u8; 4]);
        push_u32_be(&mut d, 0);
        push_u16_be(&mut d, 3);
        push_u16_be(&mut d, 256);
        push_u16_be(&mut d, 2);
        for chan in ramp.iter().take(3) {
            for &v in chan.iter() {
                push_u16_be(&mut d, v);
            }
        }
        blocks.push((*b"vcgt", d));
    }

    let num_tags = blocks.len();
    let header_size: usize = 128;
    let tag_table_size: usize = 4 + num_tags * 12;
    let data_start = header_size + tag_table_size;

    let mut all_data: Vec<u8> = Vec::new();
    let mut entries: Vec<([u8; 4], usize, usize)> = Vec::new();
    for (sig, data) in &blocks {
        let offset = data_start + all_data.len();
        entries.push((*sig, offset, data.len()));
        all_data.extend_from_slice(data);
        pad_to_4(&mut all_data);
    }

    let profile_size = data_start + all_data.len();
    let mut profile = Vec::with_capacity(profile_size);
    push_u32_be(&mut profile, profile_size as u32);
    push_u32_be(&mut profile, 0); // CMM
    push_u32_be(&mut profile, 0x0210_0000); // version 2.1
    profile.extend_from_slice(b"mntr");
    profile.extend_from_slice(b"RGB ");
    profile.extend_from_slice(b"XYZ ");
    push_u16_be(&mut profile, 2025);
    push_u16_be(&mut profile, 1);
    push_u16_be(&mut profile, 1);
    push_u16_be(&mut profile, 0);
    push_u16_be(&mut profile, 0);
    push_u16_be(&mut profile, 0);
    profile.extend_from_slice(b"acsp");
    push_u32_be(&mut profile, 0);
    push_u32_be(&mut profile, 0);
    push_u32_be(&mut profile, 0);
    push_u32_be(&mut profile, 0);
    profile.extend_from_slice(&[0u8; 8]);
    push_u32_be(&mut profile, 0);
    push_s15fixed16(&mut profile, 0.9642);
    push_s15fixed16(&mut profile, 1.0000);
    push_s15fixed16(&mut profile, 0.8249);
    push_u32_be(&mut profile, 0);
    profile.extend_from_slice(&[0u8; 16]);
    profile.extend_from_slice(&[0u8; 28]);

    push_u32_be(&mut profile, num_tags as u32);
    for (sig, offset, size) in &entries {
        profile.extend_from_slice(sig);
        push_u32_be(&mut profile, *offset as u32);
        push_u32_be(&mut profile, *size as u32);
    }
    profile.extend_from_slice(&all_data);

    let final_size = profile.len() as u32;
    profile[0..4].copy_from_slice(&final_size.to_be_bytes());
    profile
}
