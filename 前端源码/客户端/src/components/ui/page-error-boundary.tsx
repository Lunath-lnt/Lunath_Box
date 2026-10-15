import { Component, type ErrorInfo, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Box, Button, Code, HStack, Text, useColorModeValue } from "@chakra-ui/react";

interface Props {
  children: ReactNode;
  /** 传路由路径：换页时自动清掉错误态，避免一处的崩溃粘住后续所有页面 */
  resetKey?: string;
}

interface State {
  error: Error | null;
  info: string;
}

/**
 * 页面级错误边界。
 *
 * 之前整个应用没有边界：任意一个页面在 render 里读到 null 就会抛错，React 会把
 * 整棵树卸载 —— 标题栏、侧栏、背景一起消失，只剩一屏黑底，只能靠重启恢复。
 * 边界只包住内容区，崩溃页面换成一张可操作的说明卡片，其余功能照常可用。
 */
export class PageErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: "" };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("页面渲染失败:", error?.message || error);
    this.setState({ info: (info?.componentStack || "").split("\n").slice(1, 4).join(" ← ").trim() });
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null, info: "" });
    }
  }

  reset = () => this.setState({ error: null, info: "" });

  render() {
    if (!this.state.error) return this.props.children as any;
    return (
      <PageErrorFallback
        message={String(this.state.error?.message || this.state.error)}
        info={this.state.info}
        onRetry={this.reset}
      />
    );
  }
}

function PageErrorFallback({
  message,
  info,
  onRetry,
}: {
  message: string;
  info: string;
  onRetry: () => void;
}) {
  const navigate = useNavigate();
  const card = useColorModeValue("rgba(255,255,255,0.86)", "rgba(34,34,34,0.86)");
  const line = useColorModeValue("rgba(0,0,0,0.08)", "rgba(255,255,255,0.12)");
  const sub = useColorModeValue("gray.500", "whiteAlpha.600");

  const goHome = () => {
    onRetry();
    navigate("/");
  };

  return (
    <Box
      data-lunath-error-boundary="1"
      className="lunathbox-page"
      display="flex"
      alignItems="center"
      justifyContent="center"
      minH="60vh"
      px={4}
    >
      <Box
        maxW="620px"
        w="full"
        p={7}
        borderRadius="18px"
        bg={card}
        border="1px solid"
        borderColor={line}
        boxShadow="0 18px 50px rgba(0,0,0,0.18)"
      >
        <Text fontSize="19px" fontWeight="700" mb={2}>
          这个页面加载失败了
        </Text>
        <Text fontSize="13.5px" color={sub} mb={4} lineHeight="1.75">
          只是当前页面出了问题，标题栏、侧边栏和其它功能都还在正常跑。
          可以先重试，不行就回首页，或者换一页再用。
        </Text>
        <Box
          as="section"
          p={3.5}
          mb={5}
          borderRadius="12px"
          border="1px solid"
          borderColor={line}
          fontSize="12.5px"
          lineHeight="1.7"
        >
          <Code bg="transparent" px={0} whiteSpace="normal" fontSize="12.5px" display="block">
            {message.slice(0, 300)}
          </Code>
          {info && (
            <Text color={sub} fontSize="11.5px" mt={2} lineHeight="1.6" style={{ wordBreak: "break-all" }}>
              {info.slice(0, 220)}
            </Text>
          )}
        </Box>
        <HStack spacing={3}>
          <Button onClick={onRetry} size="sm" colorScheme="blue" borderRadius="10px">
            重试这一页
          </Button>
          <Button onClick={goHome} size="sm" variant="outline" borderRadius="10px">
            回到首页
          </Button>
        </HStack>
      </Box>
    </Box>
  );
}
