import {
  Box,
  Button,
  FormControl,
  FormErrorMessage,
  FormLabel,
  HStack,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Text,
  Textarea,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { LuBug, LuCheck, LuInfo } from "react-icons/lu";
import { APP_VERSION } from "@/lib/app-version";
import { useThemeColor } from "@/contexts/theme-color-context";
import { CustomSelect } from "@/components/special/custom-select";
import {
  FEEDBACK_LIMITS,
  FEEDBACK_TYPES,
  createEmptyFeedbackDraft,
  normalizeFeedbackDraft,
  submitFeedback,
  validateFeedbackDraft,
  type FeedbackDraft,
  type FeedbackFailureCode,
  type FeedbackField,
  type FeedbackFieldError,
  type FeedbackFieldErrors,
} from "@/lib/feedback";

const TYPE_LABEL_KEYS: Record<string, string> = {
  问题: "feedback.types.question",
  崩溃: "feedback.types.crash",
  建议: "feedback.types.suggestion",
  界面: "feedback.types.ui",
  其他: "feedback.types.other",
};

type SubmitStatus = "idle" | "submitting" | "success" | "error";

function failureMessageKey(code: FeedbackFailureCode): string {
  switch (code) {
    case "rate_limited":
      return "feedback.errors.rateLimited";
    case "storage_full":
      return "feedback.errors.storageFull";
    case "network":
      return "feedback.errors.network";
    case "timeout":
      return "feedback.errors.timeout";
    case "validation":
      return "feedback.errors.invalid";
    default:
      return "feedback.errors.server";
  }
}

export interface FeedbackModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * 程序内置问题反馈弹窗。
 * 首页卡片与设置页「关于」共用此组件，不跳转官网。
 */
export function FeedbackModal({ isOpen, onClose }: FeedbackModalProps) {
  const { t } = useTranslation();
  const { getActiveColor, getHoverColor, getContrastTextColor } = useThemeColor();
  const formId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const contactRef = useRef<HTMLInputElement>(null);
  const requestSeqRef = useRef(0);

  const [draft, setDraft] = useState<FeedbackDraft>(createEmptyFeedbackDraft);
  const [fieldErrors, setFieldErrors] = useState<FeedbackFieldErrors>({});
  const [status, setStatus] = useState<SubmitStatus>("idle");
  const [failureCode, setFailureCode] = useState<FeedbackFailureCode | null>(null);
  const [resultId, setResultId] = useState<number | null>(null);

  const modalBg = useColorModeValue("white", "#171717");
  const textColor = useColorModeValue("gray.800", "#ffffff");
  const subTextColor = useColorModeValue("gray.500", "#9ca3af");
  const inputBg = useColorModeValue("white", "#111111");
  const borderColor = useColorModeValue("gray.200", "#2d2d2d");
  const infoBg = useColorModeValue("gray.50", "#202020");
  const successColor = useColorModeValue("green.600", "green.300");
  const successBg = useColorModeValue("green.50", "rgba(34, 197, 94, 0.16)");
  const errorColor = useColorModeValue("red.600", "red.300");
  const errorBg = useColorModeValue("red.50", "rgba(127, 29, 29, 0.18)");

  const activeColor = getActiveColor();
  const primaryButtonProps = {
    bg: activeColor,
    color: getContrastTextColor(),
    _hover: { bg: getHoverColor() },
    _active: { bg: activeColor },
  };
  const focusProps = { focusBorderColor: activeColor };
  const themedScrollbar = {
    "&::-webkit-scrollbar": { width: "6px" },
    "&::-webkit-scrollbar-thumb": { background: activeColor, borderRadius: "3px" },
    "&::-webkit-scrollbar-track": { background: "transparent" },
  };

  const isSubmitting = status === "submitting";

  // 关闭即清空本次输入与请求状态；同时递增序号，忽略关闭后才返回的异步结果。
  useEffect(() => {
    if (isOpen) return;
    requestSeqRef.current += 1;
    setDraft(createEmptyFeedbackDraft());
    setFieldErrors({});
    setStatus("idle");
    setFailureCode(null);
    setResultId(null);
  }, [isOpen]);

  const clearFieldError = (field: FeedbackField) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const updateDraft = (field: FeedbackField, value: string) => {
    setDraft((prev) => ({ ...prev, [field]: value }));
    clearFieldError(field);
    if (status === "error") {
      setStatus("idle");
      setFailureCode(null);
    }
  };

  const fieldErrorText = (field: FeedbackField): string | undefined => {
    const code: FeedbackFieldError | undefined = fieldErrors[field];
    return code ? String(t(`feedback.errors.${code}`)) : undefined;
  };

  const handleClose = () => {
    requestSeqRef.current += 1;
    onClose();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    const normalized = normalizeFeedbackDraft(draft);
    const errors = validateFeedbackDraft(normalized);
    setFieldErrors(errors);
    setFailureCode(null);

    if (Object.keys(errors).length > 0) {
      setStatus("idle");
      if (errors.title) titleRef.current?.focus();
      else if (errors.content) contentRef.current?.focus();
      else if (errors.contact) contactRef.current?.focus();
      return;
    }

    const requestSeq = ++requestSeqRef.current;
    setStatus("submitting");

    try {
      const result = await submitFeedback(normalized, { version: APP_VERSION });
      if (requestSeq !== requestSeqRef.current) return;

      if ("id" in result) {
        setResultId(result.id);
        setDraft(createEmptyFeedbackDraft());
        setFieldErrors({});
        setStatus("success");
        return;
      }

      if (result.errors) setFieldErrors(result.errors);
      setFailureCode(result.code);
      setStatus("error");
    } catch {
      if (requestSeq !== requestSeqRef.current) return;
      setFailureCode("server");
      setStatus("error");
    }
  };

  const resetForAnother = () => {
    setDraft(createEmptyFeedbackDraft());
    setFieldErrors({});
    setFailureCode(null);
    setResultId(null);
    setStatus("idle");
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      size="xl"
      isCentered
      scrollBehavior="inside"
      initialFocusRef={titleRef}
    >
      <ModalOverlay backdropFilter="blur(4px)" />
      <ModalContent bg={modalBg} borderRadius="xl" boxShadow="xl">
        <ModalHeader color={textColor} fontSize="lg">
          <HStack spacing={2}>
            <LuBug size={18} color={activeColor} />
            <Text as="span">{t("feedback.title")}</Text>
          </HStack>
        </ModalHeader>
        <ModalCloseButton color={textColor} aria-label={String(t("feedback.close"))} />
        <ModalBody pb={6} sx={themedScrollbar}>
          {status === "success" ? (
            <VStack py={6} spacing={3} role="status" aria-live="polite">
              <Box
                w="48px"
                h="48px"
                borderRadius="full"
                bg={successBg}
                color={successColor}
                display="flex"
                alignItems="center"
                justifyContent="center"
              >
                <LuCheck size={24} />
              </Box>
              <Text fontWeight="bold" color={textColor}>
                {t("feedback.successTitle")}
              </Text>
              <Text fontSize="sm" color={subTextColor} textAlign="center">
                {t("feedback.success", { id: resultId ?? "" })}
              </Text>
            </VStack>
          ) : (
            <form id={formId} onSubmit={handleSubmit} noValidate>
              <VStack spacing={4} align="stretch">
                <Text fontSize="sm" color={subTextColor}>
                  {t("feedback.description")}
                </Text>

                <HStack spacing={4} align="start" flexDirection={{ base: "column", sm: "row" }}>
                  <FormControl isRequired isInvalid={Boolean(fieldErrors.type)} flex={1} w="full">
                    <FormLabel fontSize="sm" color={textColor}>
                      {t("feedback.typeLabel")}
                    </FormLabel>
                    <CustomSelect
                      value={draft.type}
                      onChange={(value) => updateDraft("type", value)}
                      options={FEEDBACK_TYPES.map((type) => ({
                        value: type,
                        label: t(TYPE_LABEL_KEYS[type] ?? "feedback.types.other"),
                      }))}
                      width="100%"
                      disabled={isSubmitting}
                      placeholder={t("feedback.typeLabel")}
                      aria-label={t("feedback.typeLabel")}
                    />
                    {fieldErrors.type && (
                      <FormErrorMessage fontSize="xs">{fieldErrorText("type")}</FormErrorMessage>
                    )}
                  </FormControl>

                  <Box w={{ base: "full", sm: "200px" }} flexShrink={0}>
                    <Text fontSize="sm" color={textColor} mb={2}>
                      {t("feedback.versionLabel")}
                    </Text>
                    <Box
                      px={3}
                      py="7px"
                      minH="40px"
                      borderRadius="md"
                      border="1px solid"
                      borderColor={borderColor}
                      bg={infoBg}
                    >
                      <Text fontSize="sm" fontWeight="semibold" color={textColor} lineHeight="1.35">
                        v{APP_VERSION}
                      </Text>
                      <Text fontSize="xs" color={subTextColor} lineHeight="1.35">
                        {t("feedback.versionAuto")}
                      </Text>
                    </Box>
                  </Box>
                </HStack>

                <FormControl isRequired isInvalid={Boolean(fieldErrors.title)}>
                  <FormLabel fontSize="sm" color={textColor}>
                    {t("feedback.titleLabel")}
                  </FormLabel>
                  <Input
                    ref={titleRef}
                    value={draft.title}
                    onChange={(event) => updateDraft("title", event.target.value)}
                    placeholder={String(t("feedback.titlePlaceholder"))}
                    maxLength={FEEDBACK_LIMITS.title}
                    autoComplete="off"
                    isDisabled={isSubmitting}
                    bg={inputBg}
                    borderColor={borderColor}
                    {...focusProps}
                  />
                  {fieldErrors.title && (
                    <FormErrorMessage fontSize="xs">{fieldErrorText("title")}</FormErrorMessage>
                  )}
                </FormControl>

                <FormControl isRequired isInvalid={Boolean(fieldErrors.content)}>
                  <FormLabel fontSize="sm" color={textColor}>
                    {t("feedback.contentLabel")}
                  </FormLabel>
                  <Textarea
                    ref={contentRef}
                    value={draft.content}
                    onChange={(event) => updateDraft("content", event.target.value)}
                    placeholder={String(t("feedback.contentPlaceholder"))}
                    maxLength={FEEDBACK_LIMITS.content}
                    minH="148px"
                    resize="vertical"
                    isDisabled={isSubmitting}
                    bg={inputBg}
                    borderColor={borderColor}
                    {...focusProps}
                  />
                  <Text fontSize="xs" color={subTextColor} textAlign="right" mt={1}>
                    {t("feedback.charCount", {
                      current: draft.content.length,
                      max: FEEDBACK_LIMITS.content,
                    })}
                  </Text>
                  {fieldErrors.content && (
                    <FormErrorMessage fontSize="xs">{fieldErrorText("content")}</FormErrorMessage>
                  )}
                </FormControl>

                <FormControl isInvalid={Boolean(fieldErrors.contact)}>
                  <FormLabel fontSize="sm" color={textColor}>
                    {t("feedback.contactLabel")}
                  </FormLabel>
                  <Input
                    ref={contactRef}
                    value={draft.contact}
                    onChange={(event) => updateDraft("contact", event.target.value)}
                    placeholder={String(t("feedback.contactPlaceholder"))}
                    maxLength={FEEDBACK_LIMITS.contact}
                    autoComplete="off"
                    isDisabled={isSubmitting}
                    bg={inputBg}
                    borderColor={borderColor}
                    {...focusProps}
                  />
                  {fieldErrors.contact && (
                    <FormErrorMessage fontSize="xs">{fieldErrorText("contact")}</FormErrorMessage>
                  )}
                </FormControl>

                <Box
                  px={3}
                  py={2.5}
                  borderRadius="md"
                  border="1px solid"
                  borderColor={borderColor}
                  bg={infoBg}
                >
                  <HStack align="start" spacing={2}>
                    <Box color={activeColor} mt="2px" flexShrink={0}>
                      <LuInfo size={15} />
                    </Box>
                    <Text fontSize="xs" color={subTextColor} lineHeight="1.6">
                      {t("feedback.antiAbuse")}
                    </Text>
                  </HStack>
                </Box>

                {status === "error" && failureCode && (
                  <Box
                    role="alert"
                    px={3}
                    py={2.5}
                    borderRadius="md"
                    border="1px solid"
                    borderColor={errorColor}
                    bg={errorBg}
                  >
                    <Text fontSize="sm" color={errorColor}>
                      {t(failureMessageKey(failureCode))}
                    </Text>
                  </Box>
                )}
              </VStack>
            </form>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          {status === "success" ? (
            <>
              <Button variant="ghost" onClick={resetForAnother}>
                {t("feedback.another")}
              </Button>
              <Button {...primaryButtonProps} onClick={handleClose}>
                {t("feedback.close")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={handleClose}>
                {t("feedback.cancel")}
              </Button>
              <Button
                type="submit"
                form={formId}
                {...primaryButtonProps}
                isLoading={isSubmitting}
                loadingText={String(t("feedback.submitting"))}
                leftIcon={<LuBug size={14} />}
              >
                {t("feedback.submit")}
              </Button>
            </>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
