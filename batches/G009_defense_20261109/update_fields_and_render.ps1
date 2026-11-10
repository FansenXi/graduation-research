$ErrorActionPreference = 'Stop'
$taskRoot = 'D:\Grad\轨迹博弈研究\batches\G009_defense_20261109'
$taskWord = New-Object -ComObject Word.Application
$taskWord.Visible = $false
$taskWord.DisplayAlerts = 0
$taskWord.AutomationSecurity = 3
$taskDoc = $null
try {
    $taskDoc = $taskWord.Documents.Open("$taskRoot\output\选题报告.docx", $false, $false)
    $taskDoc.TrackRevisions = $false
    if ($taskDoc.Revisions.Count -gt 0) { $taskDoc.AcceptAllRevisions() }
    $taskDoc.Repaginate()
    if ($taskDoc.TablesOfContents.Count -ne 1) { throw '目录数量不正确。' }
    foreach ($taskToc in $taskDoc.TablesOfContents) { $taskToc.Update() }
    $taskDoc.Repaginate()
    foreach ($taskToc in $taskDoc.TablesOfContents) {
        $taskToc.UpdatePageNumbers()
        $taskToc.Range.ParagraphFormat.SpaceBefore = 0
        $taskToc.Range.ParagraphFormat.SpaceAfter = 0
        $taskToc.Range.ParagraphFormat.LineSpacingRule = 4
        $taskToc.Range.ParagraphFormat.LineSpacing = 15
        foreach ($taskParagraph in $taskToc.Range.Paragraphs) {
            if ($taskParagraph.Range.Text -match '^参考文献') {
                $taskParagraph.Format.Alignment = 0
                $taskParagraph.Format.TabStops.ClearAll()
                $null = $taskParagraph.Format.TabStops.Add($taskWord.CentimetersToPoints(14.7), 2, 1)
            }
        }
    }
    $taskDoc.Repaginate()
    foreach ($taskToc in $taskDoc.TablesOfContents) { $taskToc.UpdatePageNumbers() }
    $taskDoc.Save()
    $taskPages = $taskDoc.ComputeStatistics(2)
    $taskDoc.ExportAsFixedFormat("$taskRoot\qa\proposal-final.pdf", 17)
    Write-Output "pages=$taskPages revisions=$($taskDoc.Revisions.Count)"
    $taskDoc.Close(0)
    $taskDoc = $null
} finally {
    if ($null -ne $taskDoc) { $taskDoc.Close(0) }
    $taskWord.Quit()
}
