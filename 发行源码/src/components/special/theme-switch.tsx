"use client";

import { Switch, useColorModeValue, type SwitchProps } from "@chakra-ui/react";
import { useThemeColor } from "@/contexts/theme-color-context";

type ThemeSwitchProps = SwitchProps & {
  size?: "sm" | "md" | "lg";
  isChecked?: boolean;
  onChange?: (event: React.ChangeEvent<HTMLInputElement>) => void;
  isDisabled?: boolean;
};

export function ThemeSwitch({ size = "md", isChecked, onChange, isDisabled, ...props }: ThemeSwitchProps) {
  const { getActiveColor } = useThemeColor();

  const defaultTrackColor = useColorModeValue("gray.200", "gray.600");
  const disabledTrackColor = useColorModeValue("gray.300", "gray.600");
  const disabledThumbColor = useColorModeValue("gray.100", "gray.500");
  const primaryColor = getActiveColor();
  const trackColor = isDisabled
    ? disabledTrackColor
    : isChecked
      ? primaryColor
      : defaultTrackColor;
  const thumbColor = isDisabled ? disabledThumbColor : "white";

  return (
    <Switch
      size={size}
      isChecked={isChecked}
      onChange={onChange}
      isDisabled={isDisabled}
      cursor={isDisabled ? "not-allowed" : "pointer"}
      sx={{
        cursor: isDisabled ? "not-allowed" : "pointer",
        "& > input": {
          cursor: isDisabled ? "not-allowed" : "pointer",
        },
        "& > input:focus-visible": {
          outline: "none !important",
          boxShadow: "none !important",
        },
        "& > span": {
          bg: trackColor,
          boxShadow: "none",
          cursor: isDisabled ? "not-allowed" : "pointer",
        },
        "& > span > span": {
          bg: thumbColor,
          boxShadow: "none",
          cursor: isDisabled ? "not-allowed" : "pointer",
        },
        "& > input:disabled + span": {
          bg: disabledTrackColor,
          opacity: 1,
          cursor: "not-allowed",
        },
        "& > input:disabled + span > span": {
          bg: disabledThumbColor,
          cursor: "not-allowed",
        },
        "&:hover > span": {
          bg: trackColor,
        },
        "&:has(input:focus-visible) > span": {
          outline: "2px solid",
          outlineColor: primaryColor,
          outlineOffset: "2px",
        },
      }}
      {...props}
    />
  );
}
