$ErrorActionPreference = 'Stop'
$taskRoot = 'D:\Grad\mailuo\report'
$taskWord = New-Object -ComObject Word.Application
$taskWord.Visible = $false
$taskWord.DisplayAlerts = 0
$taskWord.AutomationSecurity = 3
$taskDoc = $null
try {
    $taskDoc = $taskWord.Documents.Open("$taskRoot\output\report.docx", $false, $false)
    $taskDoc.TrackRevisions = $false
    if ($taskDoc.Revisions.Count -gt 0) { $taskDoc.AcceptAllRevisions() }
    $taskDoc.Repaginate()
    if ($taskDoc.TablesOfContents.Count -ne 1) { throw 'Unexpected TOC count' }
    foreach ($taskToc in $taskDoc.TablesOfContents) { $taskToc.Update() }
    $taskDoc.Repaginate()
    foreach ($taskToc in $taskDoc.TablesOfContents) {
        $taskToc.UpdatePageNumbers()
        $taskToc.Range.Font.Size = 10.5
        $taskToc.Range.ParagraphFormat.SpaceBefore = 0
        $taskToc.Range.ParagraphFormat.SpaceAfter = 0
        $taskToc.Range.ParagraphFormat.LineSpacingRule = 0
        $taskToc.Range.ParagraphFormat.LineSpacing = 12
        foreach ($taskParagraph in $taskToc.Range.Paragraphs) {
            $taskParagraph.Format.TabStops.ClearAll()
            $null = $taskParagraph.Format.TabStops.Add($taskWord.CentimetersToPoints(14.4), 2, 1)
        }
    }
    $taskDoc.Save()
    $taskPages = $taskDoc.ComputeStatistics(2)
    $taskChars = $taskDoc.ComputeStatistics(3)
    $taskDoc.ExportAsFixedFormat("$taskRoot\qa\proposal.pdf", 17)
    Write-Output "pages=$taskPages chars=$taskChars"
    $taskDoc.Close(0)
    $taskDoc = $null
} finally {
    if ($null -ne $taskDoc) { $taskDoc.Close(0) }
    $taskWord.Quit()
}
