$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
$word.AutomationSecurity = 3
$doc = $null
try {
    $path = (Resolve-Path (Join-Path $PSScriptRoot 'output/选题报告.docx')).Path
    $doc = $word.Documents.Open($path, $false, $false)
    $doc.Repaginate()
    if ($doc.TablesOfContents.Count -ne 1) { throw 'Unexpected table of contents count' }
    $toc = $doc.TablesOfContents.Item(1)
    $toc.UpdatePageNumbers()
    $doc.Repaginate()
    $toc.UpdatePageNumbers()
    $doc.Save()
    $pdf = Join-Path $PSScriptRoot 'qa/选题报告.pdf'
    $doc.ExportAsFixedFormat($pdf, 17)
    Write-Output "pages=$($doc.ComputeStatistics(2)) revisions=$($doc.Revisions.Count)"
} finally {
    if ($null -ne $doc) { $doc.Close(0) }
    $word.Quit()
}
