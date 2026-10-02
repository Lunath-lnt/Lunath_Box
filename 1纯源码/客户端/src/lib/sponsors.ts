"use client";

// 赞助收款码：优先用服务器 sponsors.json 里配置的图，拿不到时回退安装包内置的
// public/sponsor/*（两张都是裁掉海报、只留二维码本身的可扫描图）。
// 之前赞助页回退指向 /sponsor/alipay.webp，而打包资源里根本没有这个文件，
// 断网或服务器未配置时就是一个破图占位。

import { invoke } from "@tauri-apps/api/core";

export interface SponsorQr {
  wechat: string;
  alipay: string;
}

const BUNDLED: SponsorQr = {
  wechat: "/sponsor/wechat.png",
  alipay: "/sponsor/alipay.png",
};

let cached: SponsorQr | null = null;

/** 读取收款码地址（进程内缓存一次，赞助页 / 关于页 / 更新弹窗共用） */
export async function fetchSponsorQr(): Promise<SponsorQr> {
  if (cached) return cached;
  try {
    const data = await invoke<{ wechat_qr?: string; alipay_qr?: string }>("get_sponsors");
    cached = {
      wechat: String(data?.wechat_qr || "").trim() || BUNDLED.wechat,
      alipay: String(data?.alipay_qr || "").trim() || BUNDLED.alipay,
    };
  } catch {
    cached = BUNDLED;
  }
  return cached;
}
