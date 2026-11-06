param([Parameter(Mandatory=$true)][string]$InputDirectory,
      [Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$word=New-Object -ComObject Word.Application
$word.Visible=$false
$word.DisplayAlerts=0
try {
  foreach($name in @('选题报告','论文工作计划表')) {
    $path=Join-Path $InputDirectory ($name+'.docx')
    $pdf=Join-Path $OutputDirectory ($name+'.pdf')
    $doc=$word.Documents.Open($path,$false,$true)
    try { $doc.ExportAsFixedFormat($pdf,17) } finally { $doc.Close(0) }
    Write-Output "Word PDF: $pdf"
  }
} finally { $word.Quit(); [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) }
$ppt=New-Object -ComObject PowerPoint.Application
try {
  $path=Join-Path $InputDirectory '开题答辩_图解优化版.pptx'
  $deck=$ppt.Presentations.Open($path,$true,$false,$false)
  try {
    $slideDir=Join-Path $OutputDirectory 'slides'
    New-Item -ItemType Directory -Force -Path $slideDir | Out-Null
    foreach($slide in $deck.Slides) {
      $image=Join-Path $slideDir ('slide-{0:D2}.png' -f $slide.SlideIndex)
      $slide.Export($image,'PNG',1600,900)
    }
    Write-Output "PowerPoint PNGs: $($deck.Slides.Count)"
  } finally { $deck.Close() }
} finally { $ppt.Quit(); [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($ppt) }
$poppler='C:\Users\UID06604\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin\pdftoppm.exe'
foreach($name in @('选题报告','论文工作计划表')) {
  $pageDir=Join-Path $OutputDirectory $name
  New-Item -ItemType Directory -Force -Path $pageDir | Out-Null
  & $poppler '-png' '-r' '100' (Join-Path $OutputDirectory ($name+'.pdf')) (Join-Path $pageDir 'page')
  if($LASTEXITCODE -ne 0) { throw "pdftoppm failed for $name" }
  Write-Output "$name pages: $((Get-ChildItem -LiteralPath $pageDir -Filter '*.png').Count)"
}
