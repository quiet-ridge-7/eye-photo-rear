# make_voice.ps1 - build voice/*.wav from voice/phrases.json with the Windows Japanese voice.
# Run with Windows PowerShell:  powershell -ExecutionPolicy Bypass -File make_voice.ps1
Add-Type -AssemblyName System.Speech
$dir = Join-Path $PSScriptRoot "voice"
$phrases = Get-Content -Raw -Encoding UTF8 (Join-Path $dir "phrases.json") | ConvertFrom-Json
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$speaker.SelectVoice("Microsoft Haruka Desktop")
$speaker.Rate = 1
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($p in $phrases.PSObject.Properties) {
  $speaker.SetOutputToWaveFile((Join-Path $dir ($p.Name + ".wav")), $format)
  $speaker.Speak($p.Value)
}
$speaker.Dispose()
Get-ChildItem $dir -Filter *.wav | ForEach-Object { "{0} {1}" -f $_.Name, $_.Length }
