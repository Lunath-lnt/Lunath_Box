import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { LuX } from "react-icons/lu";

interface LicensePageProps {
  open: boolean;
  onClose: () => void;
}

/**
 * 许可协议弹窗：只承载协议正文，安装流程的模式选择页在下方继续。
 * 正文是既有的 GPL-3.0 中文条款，未改动任何法律文本。
 */
export default function LicensePage({ open, onClose }: LicensePageProps) {
  const { t, i18n } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (open && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [open]);

  if (!open) return null;

  const isChinese = i18n.language.startsWith("zh");

  // 走 portal 挂到 body：页面容器带入场动画，会把 position:fixed 困在容器里
  return createPortal(
    <div className="modal-overlay" onMouseDown={onClose} role="presentation">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("license_title")}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2 className="modal-title">{t("license_title")}</h2>
            <p className="modal-sub">{t("license_desc")}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}>
            <LuX size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="modal-scroll" ref={scrollRef}>
          {isChinese ? null : <p className="eula-note">{t("license_lang_note")}</p>}
          <div className="eula">
            <p className="eula-title">Lunath Box（LunathBox）最终用户许可协议</p>
            <p className="eula-meta">最后更新日期：2026年7月</p>

            <h3>重要提示</h3>
            <p>
              请仔细阅读本协议的全部条款和条件。安装或使用本软件即表示您同意受本协议的约束。如果您不同意本协议的任何条款，请不要安装或使用本软件。
            </p>

            <h3>一、软件许可</h3>
            <h4>1.1 许可性质</h4>
            <p>
              本软件采用 <strong>GNU 通用公共许可证第 3 版（GPL-3.0）</strong> 发布，是自由软件。您可以在遵守
              GPL-3.0 协议条款的前提下，自由地使用、复制、分发和修改本软件。
            </p>
            <h4>1.2 您的权利</h4>
            <p>根据 GPL-3.0 协议，您享有以下权利：</p>
            <ul>
              <li>
                <strong>使用自由</strong>：您可以出于任何目的使用本软件，包括个人、教育、商业等用途
              </li>
              <li>
                <strong>复制自由</strong>：您可以自由复制和分发本软件的副本
              </li>
              <li>
                <strong>修改自由</strong>：您可以修改本软件的源代码，以适应您的需求
              </li>
              <li>
                <strong>分发修改版的自由</strong>：您可以分发修改后的版本，但必须同样采用 GPL-3.0 协议
              </li>
            </ul>
            <h4>1.3 源代码获取</h4>
            <p>本软件的完整源代码可在以下地址获取：</p>
            <ul>
              <li>
                AtomGit 仓库：
                <a href="https://atomgit.com/Lunath/Lunath_Box" target="_blank" rel="noreferrer">
                  atomgit.com/Lunath/Lunath_Box
                </a>
              </li>
              <li>
                原项目 NexBox：
                <a href="https://github.com/MuLiuSaMa/NexBox" target="_blank" rel="noreferrer">
                  github.com/MuLiuSaMa/NexBox
                </a>
              </li>
            </ul>
            <p>本安装说明不取代 GPL-3.0；获取二进制的用户仍可依照 GPL-3.0 获取对应的完整源代码。</p>

            <h3>二、用户义务</h3>
            <h4>2.1 版权声明</h4>
            <p>您在分发本软件（无论是否经过修改）时，必须保留原始的版权声明和许可声明。</p>
            <h4>2.2 Copyleft 条款</h4>
            <p>如果您修改了本软件并进行分发，您必须：</p>
            <ul>
              <li>明确标注您对软件所做的修改</li>
              <li>以相同的 GPL-3.0 协议发布您的修改版本</li>
              <li>提供修改后版本的完整源代码</li>
            </ul>

            <h3>三、免责声明</h3>
            <h4>3.1 无担保声明</h4>
            <p>
              本软件按&quot;<strong>原样</strong>&quot;（AS IS）提供，不提供任何明示或暗示的担保，包括但不限于：
            </p>
            <ul>
              <li>对适销性的暗示担保</li>
              <li>对特定用途适用性的暗示担保</li>
              <li>对非侵权性的暗示担保</li>
            </ul>
            <h4>3.2 责任限制</h4>
            <p>
              在法律允许的最大范围内，作者及贡献者不对因使用或无法使用本软件而导致的任何损害承担责任，包括但不限于：直接损害、间接损害、偶然损害、特殊损害、后果性损害、利润损失、数据丢失、业务中断。
            </p>
            <h4>3.3 使用风险</h4>
            <p>
              使用本软件的全部风险由您自行承担。本软件涉及系统级操作（如内存清理、注册表修改、系统优化等），虽然开发者已尽最大努力确保软件的安全性和稳定性，但仍无法完全排除意外情况。建议您在使用系统优化功能前备份重要数据。
            </p>

            <h3>四、第三方组件</h3>
            <p>本软件包含以下第三方开源组件，各组件受其各自许可证条款的约束：</p>
            <table>
              <thead>
                <tr>
                  <th>组件名称</th>
                  <th>许可证</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Tauri</td>
                  <td>MIT / Apache-2.0</td>
                  <td>桌面应用框架</td>
                </tr>
                <tr>
                  <td>LibreHardwareMonitorLib</td>
                  <td>MPL-2.0</td>
                  <td>硬件监控库</td>
                </tr>
                <tr>
                  <td>WinDivert</td>
                  <td>LGPL-3.0</td>
                  <td>网络数据包捕获</td>
                </tr>
                <tr>
                  <td>Wintun</td>
                  <td>GPL-2.0 / 商业</td>
                  <td>虚拟网络适配器</td>
                </tr>
                <tr>
                  <td>NVIDIA NVAPI</td>
                  <td>NVIDIA 专有许可</td>
                  <td>NVIDIA GPU API</td>
                </tr>
                <tr>
                  <td>React</td>
                  <td>MIT</td>
                  <td>前端框架</td>
                </tr>
                <tr>
                  <td>Rust 标准库</td>
                  <td>MIT / Apache-2.0</td>
                  <td>Rust 编程语言</td>
                </tr>
              </tbody>
            </table>

            <h3>五、隐私声明</h3>
            <h4>5.1 数据收集</h4>
            <p>
              本软件核心功能<strong>纯本地运行</strong>，不会主动收集或上传您的个人数据。以下功能可能涉及网络连接：
            </p>
            <ul>
              <li>
                <strong>自动更新检查</strong>：仅检查版本信息，不上传个人数据
              </li>
              <li>
                <strong>公告获取</strong>：从服务器获取软件公告信息
              </li>
              <li>
                <strong>改枪码平台</strong>：用户提交的内容将上传至服务器
              </li>
            </ul>
            <h4>5.2 数据安全</h4>
            <p>我们重视您的隐私。本软件不会记录您的浏览历史、文件内容或其他个人敏感信息。</p>

            <h3>六、协议终止</h3>
            <h4>6.1 自动终止</h4>
            <p>如果您违反本协议的任何条款，您的许可将自动终止。</p>
            <h4>6.2 终止后的义务</h4>
            <p>
              GPL-3.0 开源部分的许可终止和恢复以 GPL-3.0 正文为准。本安装说明不要求销毁 GPL-3.0
              许可下合法持有的副本。
            </p>

            <h3>七、其他条款</h3>
            <h4>7.1 协议修订</h4>
            <p>安装说明如有更新，会在新版本中公布；这不会追溯限制已经依据 GPL-3.0 获得的权利。</p>
            <h4>7.2 可分割性</h4>
            <p>如果本协议的任何条款被有管辖权的法院认定为无效或不可执行，该条款的无效不影响本协议其他条款的效力。</p>
            <h4>7.3 完整协议</h4>
            <p>本协议构成您与作者之间关于使用本软件的完整协议，并取代所有先前的口头或书面协议。</p>
            <h4>7.4 联系信息</h4>
            <p>如有任何问题或建议，可通过以下方式联系：</p>
            <ul>
              <li>
                GitHub：<a href="https://github.com/Lunath/LunathBox" target="_blank" rel="noreferrer">github.com/Lunath/LunathBox</a>
              </li>
              <li>
                官方网站：<a href="https://lunath.top" target="_blank" rel="noreferrer">lunath.top</a>
              </li>
            </ul>
            <p className="eula-end">继续安装即表示您已阅读并同意本协议的全部条款。</p>
          </div>
        </div>

        <footer className="modal-foot">
          <span className="modal-foot-note">{t("license_foot_note")}</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            {t("license_read_done")}
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
}
