<#
.SYNOPSIS
  读取 PE 文件的 Windows 资源目录（图标组 / 清单 / 版本），用于校验安装器 exe 真的带图标、
  清单里真的是 requireAdministrator。纯 Win32 API，不依赖 mt.exe 或任何外部工具。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File Get-ExeResources.ps1 -Path ..\..\发行版\Lunath_Box_12.8.0.exe -ShowManifest
#>
param(
    [Parameter(Mandatory = $true)][string]$Path,
    [switch]$ShowManifest
)

if (-not (Test-Path -LiteralPath $Path)) { throw "文件不存在: $Path" }

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class ExeRes
{
    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    const uint LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x00000020;

    delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
    delegate bool EnumResTypeProc(IntPtr hModule, IntPtr lpszType, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FreeLibrary(IntPtr hModule);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EnumResourceNamesW(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpEnumFunc, IntPtr lParam);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EnumResourceTypesW(IntPtr hModule, EnumResTypeProc lpEnumFunc, IntPtr lParam);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr FindResourceW(IntPtr hModule, IntPtr lpName, IntPtr lpType);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr LoadResource(IntPtr hModule, IntPtr hResInfo);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr LockResource(IntPtr hResData);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint SizeofResource(IntPtr hModule, IntPtr hResInfo);

    static List<string> _names = new List<string>();
    static EnumResNameProc _nameCb = new EnumResNameProc(NameCallback);
    static List<string> _types = new List<string>();
    static EnumResTypeProc _typeCb = new EnumResTypeProc(TypeCallback);

    static string IdToString(IntPtr p)
    {
        long v = p.ToInt64();
        if (v > 0 && v <= 0xFFFF) { return "#" + v.ToString(); }
        return Marshal.PtrToStringUni(p);
    }

    static bool NameCallback(IntPtr h, IntPtr type, IntPtr name, IntPtr param)
    {
        _names.Add(IdToString(name));
        return true;
    }

    static bool TypeCallback(IntPtr h, IntPtr type, IntPtr param)
    {
        _types.Add(IdToString(type));
        return true;
    }

    public static IntPtr Open(string path)
    {
        return LoadLibraryExW(path, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
    }

    public static void Close(IntPtr h) { FreeLibrary(h); }

    public static string[] Types(IntPtr h)
    {
        _types = new List<string>();
        EnumResourceTypesW(h, _typeCb, IntPtr.Zero);
        return _types.ToArray();
    }

    public static string[] Names(IntPtr h, int type)
    {
        _names = new List<string>();
        EnumResourceNamesW(h, (IntPtr)type, _nameCb, IntPtr.Zero);
        return _names.ToArray();
    }

    public static byte[] Read(IntPtr h, int type, int id)
    {
        IntPtr info = FindResourceW(h, (IntPtr)id, (IntPtr)type);
        if (info == IntPtr.Zero) { return null; }
        IntPtr data = LoadResource(h, info);
        if (data == IntPtr.Zero) { return null; }
        uint size = SizeofResource(h, info);
        IntPtr ptr = LockResource(data);
        if (ptr == IntPtr.Zero || size == 0) { return null; }
        byte[] buf = new byte[size];
        Marshal.Copy(ptr, buf, 0, (int)size);
        return buf;
    }
}
'@

$RT_ICON = 3
$RT_GROUP_ICON = 14
$RT_MANIFEST = 24

$full = (Resolve-Path -LiteralPath $Path).Path
$item = Get-Item -LiteralPath $full
$h = [ExeRes]::Open($full)
if ($h -eq [IntPtr]::Zero) { throw "LoadLibraryExW 失败: $full" }

try {
    Write-Output ("FILE           : " + $full)
    Write-Output ("SIZE           : {0:N1} MB ({1} bytes)" -f ($item.Length / 1MB), $item.Length)
    Write-Output ("SHA256         : " + (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash)
    $vi = $item.VersionInfo
    Write-Output ("FileVersion    : " + $vi.FileVersion)
    Write-Output ("ProductVersion : " + $vi.ProductVersion)
    Write-Output ("FileDescription: " + $vi.FileDescription)
    Write-Output ("ProductName    : " + $vi.ProductName)

    $types = [ExeRes]::Types($h)
    Write-Output ("RESOURCE TYPES : " + ($types -join ', '))

    $icons = [ExeRes]::Names($h, $RT_ICON)
    $groups = [ExeRes]::Names($h, $RT_GROUP_ICON)
    Write-Output ("RT_GROUP_ICON  : {0} [{1}]" -f $groups.Count, ($groups -join ', '))
    Write-Output ("RT_ICON        : {0} 个" -f $icons.Count)
    if ($groups.Count -eq 0) { Write-Output "ICON_VERDICT   : FAIL (exe 没有图标组，资源管理器里会显示默认白图标)" }
    else { Write-Output "ICON_VERDICT   : OK" }

    $mf = [ExeRes]::Read($h, $RT_MANIFEST, 1)
    if ($mf -ne $null) {
        $txt = [Text.Encoding]::UTF8.GetString($mf)
        if ($txt -match 'requestedExecutionLevel[^>]*level="([^"]+)"') {
            Write-Output ("MANIFEST LEVEL : " + $matches[1])
        } else {
            Write-Output "MANIFEST LEVEL : (未声明 requestedExecutionLevel)"
        }
        if ($ShowManifest) { Write-Output "--- MANIFEST BEGIN ---"; Write-Output $txt; Write-Output "--- MANIFEST END ---" }
    } else {
        Write-Output "MANIFEST       : 未找到 RT_MANIFEST(#1)"
    }
}
finally {
    [ExeRes]::Close($h)
}
