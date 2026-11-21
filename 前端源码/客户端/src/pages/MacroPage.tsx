import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Box,
  Button,
  HStack,
  IconButton,
  Input,
  NumberInput,
  NumberInputField,
  Switch,
  Text,
  Textarea,
  useColorModeValue,
  VStack,
} from "@chakra-ui/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, ChevronUp, Circle, Crosshair, MousePointerClick, Play, Plus, Square, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { LiquidGlassCard } from "@/components/special/liquid-glass-card";
import { CustomSelect } from "@/components/special/custom-select";
import { useBackground } from "@/contexts/background-context";

interface MacroStep {
  kind: string;
  x: number;
  y: number;
  x2: number;
  y2: number;
  button: string;
  clicks: number;
  key: string;
  text: string;
  ms: number;
  delta: number;
  times: number;
  image: string;
  threshold: number;
  color: string;
  tolerance: number;
  region: number[];
  clickAfter: boolean;
  offsetX: number;
  offsetY: number;
  timeoutMs: number;
  enabled: boolean;
  comment: string;
}

interface Macro {
  id: string;
  name: string;
  description: string;
  steps: MacroStep[];
  repeat: number;
  intervalMs: number;
  updatedAt: number;
}

interface MacroRunStatus {
  running: boolean;
  macroId: string;
  macroName: string;
  stepIndex: number;
  stepCount: number;
  round: number;
  message: string;
  lastError: string;
}

interface RunRecord {
  macroId: string;
  macroName: string;
  startedAt: number;
  endedAt: number;
  rounds: number;
  steps: number;
  ok: boolean;
  detail: string;
}

const STEP_KINDS = [
  "click",
  "move",
  "drag",
  "key",
  "text",
  "delay",
  "scroll",
  "loopStart",
  "loopEnd",
  "findImage",
  "waitImage",
  "findColor",
  "waitColor",
];

function blankStep(kind: string): MacroStep {
  return {
    kind: kind,
    x: 0,
    y: 0,
    x2: 0,
    y2: 0,
    button: "left",
    clicks: 1,
    key: "",
    text: "",
    ms: 100,
    delta: -1,
    times: 1,
    image: "",
    threshold: 0.9,
    color: "#FFFFFF",
    tolerance: 10,
    region: [],
    clickAfter: true,
    offsetX: 0,
    offsetY: 0,
    timeoutMs: 3000,
    enabled: true,
    comment: "",
  };
}

function newMacro(): Macro {
  return {
    id: "",
    name: "",
    description: "",
    steps: [blankStep("click"), blankStep("delay")],
    repeat: 1,
    intervalMs: 0,
    updatedAt: 0,
  };
}

function describeStep(s: MacroStep): string {
  const body = (() => {
    switch (s.kind) {
      case "click":
        return s.x + "," + s.y + "  " + s.button + " x" + s.clicks;
      case "move":
        return s.x + "," + s.y;
      case "drag":
        return s.x + "," + s.y + " 拖到 " + s.x2 + "," + s.y2;
      case "key":
        return s.key ? s.key + " x" + s.clicks : "-";
      case "text":
        return s.text.slice(0, 40);
      case "delay":
        return s.ms + " ms";
      case "scroll":
        return s.delta + " 格";
      case "loopStart":
        return s.times === 0 ? "无限循环" : "循环 x" + s.times;
      case "loopEnd":
        return "循环结束";
      case "findImage":
        return (s.image || "未选模板") + " 相似度 " + Math.round(s.threshold * 100) + "%";
      case "waitImage":
        return "等 " + (s.image || "未选模板") + " 出现";
      case "findColor":
        return (s.color || "-") + " 容差 " + s.tolerance;
      case "waitColor":
        return "等 " + (s.color || "-") + " 出现";
      default:
        return "";
    }
  })();
  return s.enabled ? body : "[停用] " + body;
}

function BlockCard({ children }: { children: React.ReactNode }) {
  const { liquidGlassEnabled } = useBackground();
  const cardBg = useColorModeValue("white", "#111111");
  const borderColor = useColorModeValue("gray.200", "#333333");
  const inner = (
    <VStack align="stretch" spacing={4}>
      {children}
    </VStack>
  );
  if (liquidGlassEnabled) {
    return (
      <LiquidGlassCard w="full" p={6}>
        {inner}
      </LiquidGlassCard>
    );
  }
  return (
    <Box bg={cardBg} borderRadius="xl" border="1px solid" borderColor={borderColor} w="full" p={6}>
      {inner}
    </Box>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  const subText = useColorModeValue("gray.500", "gray.400");
  return (
    <HStack spacing={2} align="flex-start">
      <Text w="6.5rem" pt={1} fontSize="sm" color={subText}>
        {label}
      </Text>
      <HStack spacing={2} flex={1} wrap="wrap">
        {children}
      </HStack>
    </HStack>
  );
}

function Num({
  value,
  set,
  w,
  min,
}: {
  value: number;
  set: (v: number) => void;
  w?: string;
  min?: number;
}) {
  return (
    <NumberInput
      size="sm"
      w={w ?? "110px"}
      min={min}
      value={value}
      onChange={(_: string, v: number) => set(Number.isNaN(v) ? 0 : v)}
    >
      <NumberInputField />
    </NumberInput>
  );
}

function StepEditor({
  step,
  onChange,
  onCapture,
  onTest,
}: {
  step: MacroStep;
  onChange: (patch: Partial<MacroStep>) => void;
  onCapture: () => void;
  onTest: () => void;
}) {
  const subText = useColorModeValue("gray.500", "gray.400");

  const pickCursor = () => {
    invoke<number[]>("macro_get_cursor")
      .then((p) => onChange({ x: p[0], y: p[1] }))
      .catch(() => {});
  };
  const pickCursor2 = () => {
    invoke<number[]>("macro_get_cursor")
      .then((p) => onChange({ x2: p[0], y2: p[1] }))
      .catch(() => {});
  };
  const pickColor = () => {
    invoke<string>("macro_pick_color_at_cursor")
      .then((c) => onChange({ color: c }))
      .catch(() => {});
  };

  return (
    <VStack align="stretch" spacing={2}>
      <Row label="启用">
        <Switch isChecked={step.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
        <Button size="sm" variant="outline" onClick={onTest}>
          试跑这一步
        </Button>
        <Text fontSize="sm" color={subText}>
          试跑前先把鼠标移到目标窗口
        </Text>
      </Row>

      {(step.kind === "click" || step.kind === "move" || step.kind === "drag") && (
        <Row label="起点 X / Y">
          <Num value={step.x} set={(v) => onChange({ x: v })} />
          <Num value={step.y} set={(v) => onChange({ y: v })} />
          <Button size="sm" leftIcon={<Crosshair size={14} />} onClick={pickCursor}>
            取光标
          </Button>
        </Row>
      )}
      {step.kind === "drag" && (
        <Row label="终点 X / Y">
          <Num value={step.x2} set={(v) => onChange({ x2: v })} />
          <Num value={step.y2} set={(v) => onChange({ y2: v })} />
          <Button size="sm" leftIcon={<Crosshair size={14} />} onClick={pickCursor2}>
            取光标
          </Button>
        </Row>
      )}
      {(step.kind === "click" || step.kind === "drag") && (
        <Row label="键位">
          <CustomSelect
            width="6.875rem"
            value={step.button}
            onChange={(value) => onChange({ button: value })}
            options={[
              { value: "left", label: "左键" },
              { value: "right", label: "右键" },
              { value: "middle", label: "中键" },
            ]}
            aria-label="鼠标键位"
          />
          {step.kind === "click" && <Num value={step.clicks} set={(v) => onChange({ clicks: v })} w="5.625rem" min={1} />}
          {step.kind === "click" && (
            <Text fontSize="sm" color={subText}>
              2 = 双击
            </Text>
          )}
        </Row>
      )}
      {step.kind === "key" && (
        <Row label="按键">
          <Input
            size="sm"
            w="min(15rem, 100%)"
            placeholder="Ctrl+C / F5 / Enter"
            value={step.key}
            onChange={(e) => onChange({ key: e.target.value })}
          />
          <Num value={step.clicks} set={(v) => onChange({ clicks: v })} w="5.625rem" min={1} />
          <Text fontSize="sm" color={subText}>
            重复次数
          </Text>
        </Row>
      )}
      {step.kind === "text" && (
        <Row label="文本">
          <Textarea size="sm" rows={2} w="min(20rem, 100%)" value={step.text} onChange={(e) => onChange({ text: e.target.value })} />
        </Row>
      )}
      {step.kind === "delay" && (
        <Row label="等待">
          <Num value={step.ms} set={(v) => onChange({ ms: v })} w="min(8.75rem, 100%)" min={0} />
          <Text fontSize="sm">毫秒</Text>
        </Row>
      )}
      {step.kind === "scroll" && (
        <Row label="滚轮格数">
          <Num value={step.delta} set={(v) => onChange({ delta: v })} />
          <Text fontSize="sm" color={subText}>
            正数向上
          </Text>
        </Row>
      )}
      {step.kind === "loopStart" && (
        <Row label="循环次数">
          <Num value={step.times} set={(v) => onChange({ times: v })} min={0} />
          <Text fontSize="sm" color={subText}>
            0 = 无限，需要在后面放一个「循环结束」
          </Text>
        </Row>
      )}
      {(step.kind === "findImage" || step.kind === "waitImage") && (
        <Row label="模板图">
          <Input
            size="sm"
            w="min(18.75rem, 100%)"
            placeholder="模板图片的绝对路径"
            value={step.image}
            onChange={(e) => onChange({ image: e.target.value })}
          />
          <Button size="sm" onClick={onCapture}>
            把搜索区截成模板
          </Button>
        </Row>
      )}
      {(step.kind === "findImage" || step.kind === "waitImage") && (
        <>
          <Row label="相似度阈值">
            <Num value={step.threshold} set={(v) => onChange({ threshold: v })} w="min(6.25rem, 100%)" />
            <Text fontSize="sm" color={subText}>
              0~1，越大越严格，建议 0.9
            </Text>
          </Row>
          <Row label="搜索区">
            <Input
              size="sm"
              w="min(16.25rem, 100%)"
              placeholder="留空 = 主屏全屏，或填 x,y,w,h"
              value={step.region.join(",")}
              onChange={(e) => {
                const parts = e.target.value
                  .split(",")
                  .map((x) => parseInt(x.trim(), 10))
                  .filter((x) => !Number.isNaN(x));
                onChange({ region: parts });
              }}
            />
            <Text fontSize="sm" color={subText}>
              先填这块再点左边按钮，就把这块存成模板
            </Text>
          </Row>
        </>
      )}
      {(step.kind === "findColor" || step.kind === "waitColor") && (
        <>
          <Row label="目标颜色">
            <Input
              size="sm"
              w="min(8.75rem, 100%)"
              placeholder="#RRGGBB"
              value={step.color}
              onChange={(e) => onChange({ color: e.target.value })}
            />
            <Button size="sm" leftIcon={<Crosshair size={14} />} onClick={pickColor}>
              取光标颜色
            </Button>
          </Row>
          <Row label="容差">
            <Num value={step.tolerance} set={(v) => onChange({ tolerance: v })} w="min(6.25rem, 100%)" min={0} />
            <Text fontSize="sm" color={subText}>
              0~255，每个通道允许的偏差
            </Text>
          </Row>
        </>
      )}
      {(step.kind === "findImage" || step.kind === "findColor") && (
        <>
          <Row label="找到后点击">
            <Switch isChecked={step.clickAfter} onChange={(e) => onChange({ clickAfter: e.target.checked })} />
          </Row>
          {step.clickAfter && (
            <Row label="点击偏移 X / Y">
              <Num value={step.offsetX} set={(v) => onChange({ offsetX: v })} />
              <Num value={step.offsetY} set={(v) => onChange({ offsetY: v })} />
            </Row>
          )}
        </>
      )}
      {(step.kind === "findImage" ||
        step.kind === "waitImage" ||
        step.kind === "findColor" ||
        step.kind === "waitColor") && (
        <Row label="等待上限">
          <Num value={step.timeoutMs} set={(v) => onChange({ timeoutMs: v })} w="min(8.75rem, 100%)" min={0} />
          <Text fontSize="sm" color={subText}>
            毫秒，0 = 默认 5 秒，超时即报错停下
          </Text>
        </Row>
      )}
    </VStack>
  );
}

export default function MacroPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const subText = useColorModeValue("gray.500", "gray.400");

  const [macros, setMacros] = useState<Macro[]>([]);
  const [currentId, setCurrentId] = useState("");
  const [selected, setSelected] = useState(0);
  const [status, setStatus] = useState<MacroRunStatus | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [ioPath, setIoPath] = useState("");
  const [shareCode, setShareCode] = useState("");
  const [msg, setMsg] = useState("");
  const [delaySecs, setDelaySecs] = useState(5);
  const [recording, setRecording] = useState(false);
  const saveTimer = useRef<number | null>(null);
  const loaded = useRef(false);

  const current = useMemo(() => macros.find((m) => m.id === currentId) ?? null, [macros, currentId]);

  const reloadRuns = useCallback(() => {
    invoke<RunRecord[]>("macro_runs")
      .then(setRuns)
      .catch(() => {});
  }, []);

  useEffect(() => {
    invoke<Macro[]>("macro_list")
      .then((list) => {
        setMacros(list);
        if (list.length > 0) {
          setCurrentId(list[0].id);
        }
        loaded.current = true;
      })
      .catch(() => {
        loaded.current = true;
      });
    invoke<MacroRunStatus>("macro_status")
      .then(setStatus)
      .catch(() => {});
    reloadRuns();
  }, [reloadRuns]);

  useEffect(() => {
    const un = listen<MacroRunStatus>("macro-progress", (e) => {
      setStatus(e.payload);
      if (!e.payload.running) {
        reloadRuns();
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, [reloadRuns]);

  useEffect(() => {
    if (!loaded.current) {
      return;
    }
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
    }
    saveTimer.current = window.setTimeout(() => {
      invoke("macro_save", { macros }).catch(() => {});
    }, 600);
    return () => {
      if (saveTimer.current) {
        window.clearTimeout(saveTimer.current);
      }
    };
  }, [macros]);

  const patchCurrent = useCallback(
    (patch: Partial<Macro>) => {
      setMacros((prev) => prev.map((m) => (m.id === currentId ? { ...m, ...patch } : m)));
    },
    [currentId],
  );

  const patchStep = useCallback(
    (index: number, patch: Partial<MacroStep>) => {
      if (!current) {
        return;
      }
      const steps = current.steps.map((s, i) => (i === index ? { ...s, ...patch } : s));
      patchCurrent({ steps });
    },
    [current, patchCurrent],
  );

  const addMacro = useCallback(() => {
    const m = newMacro();
    m.id = "macro-" + String(Date.now());
    m.name = t("macro.untitled");
    setMacros((prev) => [...prev, m]);
    setCurrentId(m.id);
    setSelected(0);
  }, [t]);

  const removeMacro = useCallback(() => {
    if (!current) {
      return;
    }
    const id = current.id;
    setMacros((prev) => {
      const next = prev.filter((m) => m.id !== id);
      setCurrentId(next.length > 0 ? next[0].id : "");
      return next;
    });
    setSelected(0);
  }, [current]);

  const run = useCallback(() => {
    if (!current) {
      return;
    }
    invoke("macro_save", { macros })
      .then(() => invoke("macro_run", { id: current.id }))
      .catch(() => {});
  }, [current, macros]);

  const runDelayed = useCallback(() => {
    if (!current) {
      return;
    }
    invoke("macro_save", { macros })
      .then(() => invoke("macro_run_delayed", { id: current.id, secs: delaySecs }))
      .then(() => setMsg(t("macro.delayStarted") + " " + String(delaySecs) + " 秒"))
      .catch((e) => setMsg(String(e)));
  }, [current, macros, delaySecs, t]);

  const stop = useCallback(() => {
    invoke("macro_stop").catch(() => {});
  }, []);

  const startRecord = useCallback(() => {
    invoke("macro_record_start", { minMoveIntervalMs: 300 })
      .then(() => setRecording(true))
      .catch((e) => setMsg(String(e)));
  }, []);

  const stopRecord = useCallback(() => {
    invoke<MacroStep[]>("macro_record_stop")
      .then((steps) => {
        setRecording(false);
        if (current && steps.length > 0) {
          const merged = [...current.steps, ...steps];
          patchCurrent({ steps: merged });
          setSelected(merged.length - 1);
        }
        setMsg(t("macro.recorded") + " " + String(steps.length));
      })
      .catch((e) => {
        setRecording(false);
        setMsg(String(e));
      });
  }, [current, patchCurrent, t]);

  const addStep = useCallback(
    (kind: string) => {
      if (!current) {
        return;
      }
      const steps = [...current.steps, blankStep(kind)];
      patchCurrent({ steps });
      setSelected(steps.length - 1);
    },
    [current, patchCurrent],
  );

  const removeStep = useCallback(
    (index: number) => {
      if (!current) {
        return;
      }
      const steps = current.steps.filter((_, i) => i !== index);
      patchCurrent({ steps });
      setSelected((s) => Math.max(0, Math.min(s, steps.length - 1)));
    },
    [current, patchCurrent],
  );

  const moveStep = useCallback(
    (index: number, dir: number) => {
      if (!current) {
        return;
      }
      const target = index + dir;
      if (target < 0 || target >= current.steps.length) {
        return;
      }
      const steps = [...current.steps];
      const tmp = steps[index];
      steps[index] = steps[target];
      steps[target] = tmp;
      patchCurrent({ steps });
      setSelected(target);
    },
    [current, patchCurrent],
  );

  const step = current ? current.steps[selected] : undefined;

  const captureTemplate = useCallback(() => {
    if (!step) {
      return;
    }
    const region = step.region.length === 4 ? step.region : [0, 0, 0, 0];
    invoke<string>("macro_capture_template", {
      x: region[0],
      y: region[1],
      w: region[2],
      h: region[3],
      name: step.image,
    })
      .then((path) => {
        patchStep(selected, { image: path });
        setMsg(t("macro.templateSaved") + " " + path);
      })
      .catch((e) => setMsg(String(e)));
  }, [step, selected, patchStep, t]);

  const testStep = useCallback(() => {
    if (!step) {
      return;
    }
    invoke<string>("macro_test_step", { step })
      .then((r) => setMsg(r))
      .catch((e) => setMsg(String(e)));
  }, [step]);

  const exportAll = useCallback(() => {
    invoke<string>("macro_export_file", { macros: macros, path: ioPath })
      .then((p) => setMsg(t("macro.exported") + " " + p))
      .catch((e) => setMsg(String(e)));
  }, [macros, ioPath, t]);

  const importFile = useCallback(() => {
    invoke<Macro[]>("macro_import_file", { path: ioPath })
      .then((list) => {
        setMacros((prev) => [...prev, ...list]);
        setMsg(t("macro.imported") + " " + String(list.length));
      })
      .catch((e) => setMsg(String(e)));
  }, [ioPath, t]);

  const encodeCurrent = useCallback(() => {
    if (!current) {
      return;
    }
    invoke<string>("macro_encode", { macro_: current })
      .then(setShareCode)
      .catch((e) => setMsg(String(e)));
  }, [current]);

  const decodeShare = useCallback(() => {
    if (!shareCode.trim()) {
      return;
    }
    invoke<Macro>("macro_decode", { code: shareCode })
      .then((m) => {
        setMacros((prev) => [...prev, m]);
        setCurrentId(m.id);
        setMsg(t("macro.shareImported"));
      })
      .catch((e) => setMsg(String(e)));
  }, [shareCode, t]);

  const clearRuns = useCallback(() => {
    invoke("macro_runs_clear")
      .then(() => reloadRuns())
      .catch(() => {});
  }, [reloadRuns]);

  const fmtTime = (ms: number) => {
    const d = new Date(ms);
    const p = (n: number) => (n < 10 ? "0" + String(n) : String(n));
    return (
      d.getFullYear() +
      "-" +
      p(d.getMonth() + 1) +
      "-" +
      p(d.getDate()) +
      " " +
      p(d.getHours()) +
      ":" +
      p(d.getMinutes()) +
      ":" +
      p(d.getSeconds())
    );
  };

  return (
    <Box px={{ base: 4, md: 8 }} py={6} maxW="min(75rem, 100%)" mx="auto">
      <HStack mb={5} spacing={3}>
        <IconButton
          aria-label="back"
          icon={<ArrowLeft size={18} />}
          size="sm"
          variant="ghost"
          onClick={() => navigate("/builtin-tools")}
        />
        <Text fontSize="xl" fontWeight="semibold">
          {t("sidebar.macro")}
        </Text>
        {status && status.running && (
          <Badge colorScheme="green">
            {t("macro.runningStep")} {status.stepIndex}/{status.stepCount}
          </Badge>
        )}
        <Box flex={1} />
        <Button
          size="sm"
          leftIcon={<MousePointerClick size={16} />}
          variant="outline"
          onClick={() => navigate("/autoclicker")}
        >
          {t("macro.autoclickerEntry")}
        </Button>
      </HStack>

      <VStack align="stretch" spacing={4}>
        <BlockCard>
          <Text fontWeight="semibold">{t("macro.listTitle")}</Text>
          <HStack wrap="wrap" spacing={2}>
            {macros.map((m) => (
              <Button
                key={m.id}
                size="sm"
                variant={m.id === currentId ? "solid" : "outline"}
                onClick={() => {
                  setCurrentId(m.id);
                  setSelected(0);
                }}
              >
                {m.name || t("macro.untitled")}
              </Button>
            ))}
            <Button size="sm" leftIcon={<Plus size={14} />} onClick={addMacro}>
              {t("macro.newMacro")}
            </Button>
          </HStack>
        </BlockCard>

        {current && (
          <>
            <BlockCard>
              <HStack spacing={3} wrap="wrap">
                <Input
                  w="min(13.75rem, 100%)"
                  size="sm"
                  value={current.name}
                  placeholder={t("macro.namePlaceholder")}
                  onChange={(e) => patchCurrent({ name: e.target.value })}
                />
                <HStack spacing={1}>
                  <Text fontSize="sm">{t("macro.repeat")}</Text>
                  <Num value={current.repeat} set={(v) => patchCurrent({ repeat: v })} w="5.625rem" min={1} />
                </HStack>
                <HStack spacing={1}>
                  <Text fontSize="sm">{t("macro.interval")}</Text>
                  <Num value={current.intervalMs} set={(v) => patchCurrent({ intervalMs: v })} w="6.875rem" min={0} />
                </HStack>
                <Button
                  size="sm"
                  colorScheme="green"
                  leftIcon={<Play size={14} />}
                  onClick={run}
                  isDisabled={status ? status.running : false}
                >
                  {t("macro.run")}
                </Button>
                <Button
                  size="sm"
                  colorScheme="red"
                  variant="outline"
                  leftIcon={<Square size={14} />}
                  onClick={stop}
                  isDisabled={!(status && status.running)}
                >
                  {t("macro.stop")}
                </Button>
                <Button size="sm" variant="ghost" colorScheme="red" leftIcon={<Trash2 size={14} />} onClick={removeMacro}>
                  {t("macro.deleteMacro")}
                </Button>
              </HStack>
              <HStack spacing={2} wrap="wrap">
                <Text fontSize="sm" color={subText}>
                  {t("macro.delayRun")}
                </Text>
                <Num value={delaySecs} set={setDelaySecs} w="5.625rem" min={1} />
                <Text fontSize="sm" color={subText}>
                  秒后自动开始
                </Text>
                <Button size="sm" variant="outline" onClick={runDelayed}>
                  {t("macro.delayStart")}
                </Button>
              </HStack>
              <HStack spacing={2} wrap="wrap">
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={<Circle size={10} fill="red.400" color="red.400" />}
                  onClick={startRecord}
                  isDisabled={recording || !!(status && status.running)}
                >
                  {t("macro.recordStart")}
                </Button>
                <Button size="sm" variant="outline" colorScheme="red" onClick={stopRecord} isDisabled={!recording}>
                  {t("macro.recordStop")}
                </Button>
                <Text fontSize="sm" color={subText}>
                  {t("macro.recordTip")}
                </Text>
              </HStack>
              {status && status.message && (
                <Text fontSize="sm" color={subText}>
                  {status.message}
                </Text>
              )}
              {msg && (
                <Text fontSize="sm" color="blue.400">
                  {msg}
                </Text>
              )}
            </BlockCard>

            <BlockCard>
              <HStack justify="space-between">
                <Text fontWeight="semibold">{t("macro.stepsTitle")}</Text>
                <CustomSelect
                  width="min(11.875rem, 100%)"
                  value=""
                  onChange={(value) => {
                    if (value) {
                      addStep(value);
                    }
                  }}
                  options={STEP_KINDS.map((k) => ({ value: k, label: t("macro.kind." + k) }))}
                  placeholder={t("macro.addStep")}
                  aria-label={t("macro.addStep")}
                />
              </HStack>

              <VStack align="stretch" spacing={1}>
                {current.steps.map((s, i) => (
                  <HStack
                    key={i}
                    px={3}
                    py={2}
                    borderRadius="md"
                    bg={i === selected ? "whiteAlpha.200" : "transparent"}
                    border="1px solid"
                    borderColor={i === selected ? "blue.400" : "transparent"}
                    cursor="pointer"
                    onClick={() => setSelected(i)}
                  >
                    <Text w="2.125rem" fontSize="sm" color={subText}>
                      {i + 1}
                    </Text>
                    <Switch
                      size="sm"
                      isChecked={s.enabled}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => patchStep(i, { enabled: e.target.checked })}
                    />
                    <Badge w="6.625rem">{t("macro.kind." + s.kind)}</Badge>
                    <Text fontSize="sm" flex={1} noOfLines={1}>
                      {describeStep(s)}
                    </Text>
                    <IconButton
                      aria-label="up"
                      size="xs"
                      variant="ghost"
                      icon={<ChevronUp size={14} />}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveStep(i, -1);
                      }}
                    />
                    <IconButton
                      aria-label="down"
                      size="xs"
                      variant="ghost"
                      icon={<ChevronDown size={14} />}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveStep(i, 1);
                      }}
                    />
                    <IconButton
                      aria-label="del"
                      size="xs"
                      variant="ghost"
                      icon={<Trash2 size={14} />}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeStep(i);
                      }}
                    />
                  </HStack>
                ))}
                {current.steps.length === 0 && (
                  <Text fontSize="sm" color={subText}>
                    {t("macro.emptySteps")}
                  </Text>
                )}
              </VStack>
            </BlockCard>

            {step && (
              <BlockCard>
                <Text fontWeight="semibold">
                  {t("macro.stepDetail")} {selected + 1}：{t("macro.kind." + step.kind)}
                </Text>
                <StepEditor
                  step={step}
                  onChange={(patch) => patchStep(selected, patch)}
                  onCapture={captureTemplate}
                  onTest={testStep}
                />
                <Textarea
                  size="sm"
                  rows={2}
                  placeholder={t("macro.commentPlaceholder")}
                  value={step.comment}
                  onChange={(e) => patchStep(selected, { comment: e.target.value })}
                />
              </BlockCard>
            )}
          </>
        )}

        <BlockCard>
          <Text fontWeight="semibold">{t("macro.shareTitle")}</Text>
          <HStack spacing={2} wrap="wrap">
            <Input
              size="sm"
              w="min(20rem, 100%)"
              placeholder={t("macro.exportPlaceholder")}
              value={ioPath}
              onChange={(e) => setIoPath(e.target.value)}
            />
            <Button size="sm" onClick={exportAll}>
              {t("macro.exportAll")}
            </Button>
            <Button size="sm" onClick={importFile}>
              {t("macro.importFile")}
            </Button>
          </HStack>
          <Text fontSize="sm" color={subText}>
            {t("macro.exportHint")}
          </Text>
          <HStack spacing={2}>
            <Button size="sm" variant="outline" onClick={encodeCurrent} isDisabled={!current}>
              {t("macro.encodeCurrent")}
            </Button>
            <Button size="sm" variant="outline" onClick={decodeShare}>
              {t("macro.decodeImport")}
            </Button>
          </HStack>
          <Textarea
            size="sm"
            rows={3}
            placeholder={t("macro.sharePlaceholder")}
            value={shareCode}
            onChange={(e) => setShareCode(e.target.value)}
          />
        </BlockCard>

        <BlockCard>
          <HStack justify="space-between">
            <Text fontWeight="semibold">{t("macro.runsTitle")}</Text>
            <Button size="sm" variant="ghost" onClick={clearRuns}>
              {t("macro.runsClear")}
            </Button>
          </HStack>
          <VStack align="stretch" spacing={1}>
            {runs.slice(0, 12).map((r, i) => (
              <HStack key={i} fontSize="sm" spacing={3}>
                <Badge colorScheme={r.ok ? "green" : "red"}>{r.ok ? t("macro.runOk") : t("macro.runFail")}</Badge>
                <Text w="min(9.375rem, 100%)">{r.macroName || t("macro.untitled")}</Text>
                <Text w="min(10.625rem, 100%)" color={subText}>
                  {fmtTime(r.startedAt)}
                </Text>
                <Text flex={1} noOfLines={1}>
                  {r.steps} 步 / {r.rounds} 轮 · {r.detail}
                </Text>
              </HStack>
            ))}
            {runs.length === 0 && (
              <Text fontSize="sm" color={subText}>
                {t("macro.runsEmpty")}
              </Text>
            )}
          </VStack>
        </BlockCard>
      </VStack>
    </Box>
  );
}
