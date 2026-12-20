$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$plan = [Console]::In.ReadToEnd() | ConvertFrom-Json
$template = $env:CI_RESUME_TEMPLATE
$output = $env:CI_RESUME_DOCX
$temp = $output + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
[IO.File]::Copy($template, $temp)
$archive = $null
try {
    $archive = [IO.Compression.ZipFile]::Open($temp, [IO.Compression.ZipArchiveMode]::Update)
    $entry = $archive.GetEntry('word/document.xml')
    if (!$entry) { throw 'The résumé base does not contain a Word document.' }
    $reader = [IO.StreamReader]::new($entry.Open())
    try { [xml]$doc = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    $ns = [Xml.XmlNamespaceManager]::new($doc.NameTable)
    $ns.AddNamespace('w', $word)
    function Set-ResumeParagraph([Xml.XmlNode]$paragraph, [string]$value) {
        $firstStyle = $paragraph.SelectSingleNode('w:r/w:rPr', $ns)
        foreach ($child in @($paragraph.ChildNodes | Where-Object LocalName -NE 'pPr')) {
            [void]$paragraph.RemoveChild($child)
        }
        $run = $doc.CreateElement('w', 'r', $word)
        if ($firstStyle) { [void]$run.AppendChild($firstStyle.CloneNode($true)) }
        $text = $doc.CreateElement('w', 't', $word)
        $text.InnerText = $value
        [void]$run.AppendChild($text)
        [void]$paragraph.AppendChild($run)
    }

    $section = ''
    $role = -1
    $bullet = 0
    $skill = 0
    $editedSummary = $false
    $editedContact = $false
    :Paragraphs foreach ($paragraph in $doc.SelectNodes('/w:document/w:body/w:p', $ns)) {
        $styleNode = $paragraph.SelectSingleNode('w:pPr/w:pStyle/@w:val', $ns)
        $style = if ($styleNode) { $styleNode.Value } else { '' }
        $original = ($paragraph.SelectNodes('.//w:t', $ns) | ForEach-Object InnerText) -join ''
        switch ($style) {
            'ResumeSubtitle' { Set-ResumeParagraph $paragraph $plan.headline; continue Paragraphs }
            'ResumeContact' { Set-ResumeParagraph $paragraph $plan.contact; $editedContact=$true; continue Paragraphs }
            'Heading1' { $section=$original.Trim(); continue Paragraphs }
            'ResumeRole' {
                if ($role -ge 0 -and $bullet -ne $plan.roles[$role].bullets.Count) { throw 'A role in the template has a different number of bullets.' }
                $role += 1
                if ($role -ge $plan.roles.Count) { throw 'The template has an unexpected role.' }
                $expected=$plan.roles[$role]
                $expectedText=$expected.company+', '+$expected.role+' '+$expected.dates
                if (($original -replace '\s+',' ').Trim() -ne $expectedText) { throw 'The template role, employer, or dates do not match the sourced résumé.' }
                $bullet=0
                continue Paragraphs
            }
            'ResumeBullet' {
                if ($role -lt 0 -or $bullet -ge $plan.roles[$role].bullets.Count) { throw 'Unexpected experience bullet in the template.' }
                Set-ResumeParagraph $paragraph $plan.roles[$role].bullets[$bullet]
                $bullet += 1
                continue Paragraphs
            }
        }
        if ($section -eq 'Professional Summary' -and !$editedSummary -and $original.Trim()) {
            Set-ResumeParagraph $paragraph $plan.summary
            $editedSummary=$true
        } elseif ($section -eq 'Skills' -and $original.Trim()) {
            if ($skill -ge $plan.skills.Count) { throw 'The template has an unexpected skill row.' }
            Set-ResumeParagraph $paragraph $plan.skills[$skill]
            $skill += 1
        }
    }
    if (!$editedSummary -or !$editedContact -or $role -ne $plan.roles.Count-1 -or
        $bullet -ne $plan.roles[$role].bullets.Count -or $skill -ne $plan.skills.Count) {
        throw 'The résumé template did not match the expected résumé sections.'
    }
    $entry.Delete()
    $stream = $archive.CreateEntry('word/document.xml').Open()
    try { $doc.Save($stream) } finally { $stream.Dispose() }
    $archive.Dispose()
    $archive = $null
    [IO.File]::Move($temp, $output)
} finally {
    if ($archive) { $archive.Dispose() }
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
}
