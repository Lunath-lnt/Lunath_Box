$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$w = Get-Process msedge, chrome | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $w) { exit 3 }
$url = if ($w.ProcessName -like '*chrome*') { 'chrome://extensions/' } else { 'edge://extensions/' }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($w.MainWindowHandle)
$cond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Edit
)
$edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
foreach ($e in $edits) {
  if ($e.Current.ClassName -eq 'OmniboxViewViews') {
    $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $vp.SetValue($url)
    $e.SetFocus()
    Start-Sleep -Milliseconds 250
    (New-Object -ComObject WScript.Shell).SendKeys('{ENTER}')
    exit 0
  }
}
exit 4
