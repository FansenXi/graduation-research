$ErrorActionPreference = 'Stop'
$taskRoot = 'D:\Grad\轨迹博弈研究\batches\G007_mathematical_model_20261105'
$taskPowerPoint = New-Object -ComObject PowerPoint.Application
$taskPresentation = $null
try {
    $taskPresentation = $taskPowerPoint.Presentations.Open("$taskRoot\output\开题答辩_图解优化版.pptx", -1, 0, 0)
    $taskPresentation.ExportAsFixedFormat("$taskRoot\qa\powerpoint-native.pdf", 2)
    Write-Output "slides=$($taskPresentation.Slides.Count)"
    $taskPresentation.Close()
    $taskPresentation = $null
} finally {
    if ($null -ne $taskPresentation) { $taskPresentation.Close() }
    $taskPowerPoint.Quit()
}
