use std::os::windows::process::CommandExt;
use std::panic;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use std::{env, fs, path::Path, path::PathBuf};
use sysinfo::System;
use tauri::Manager;
use tauri_plugin_store::StoreExt;
use winreg::enums::*;
use winreg::RegKey;
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
use windows_sys::Win32::System::ProcessStatus::{
    EmptyWorkingSet, K32EnumProcesses, K32GetProcessImageFileNameW, K32GetProcessMemoryInfo,
    PROCESS_MEMORY_COUNTERS,
};
use windows_sys::Win32::System::Memory::SetSystemFileCacheSize;
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, SetPriorityClass, SetProcessAffinityMask,
    SetProcessWorkingSetSize, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA, PROCESS_VM_READ,
};

pub(crate) const CREATE_NO_WINDOW: u32 = 0x08000000;

mod pagefile;
pub(crate) use pagefile::*;

mod misc;
pub(crate) use misc::*;

mod registry;
pub(crate) use registry::*;

// 新增：注册表键值冲突检测（含 aq_registry 全量 .reg 的单测）
mod conflict_check;
pub(crate) use conflict_check::*;

mod peripheral;
pub(crate) use peripheral::*;

mod winupdate;
pub(crate) use winupdate::*;

mod power_plans;
pub(crate) use power_plans::*;

mod game_process;
pub(crate) use game_process::*;

mod memory_limit;
pub(crate) use memory_limit::*;

mod cleanup;
pub(crate) use cleanup::*;

mod ace;
pub(crate) use ace::*;

mod power;
pub(crate) use power::*;

mod memory;
pub(crate) use memory::*;

mod process;
pub(crate) use process::*;

