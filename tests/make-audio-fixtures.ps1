# Windows PowerShell 5.1. Generate a synthetic waveform with the OS encoders.
param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFolder,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Media.MediaProperties.MediaEncodingProfile,Windows.Media.MediaProperties,ContentType=WindowsRuntime]
$null = [Windows.Media.Transcoding.MediaTranscoder,Windows.Media.Transcoding,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
function Await-Result($operation, [Type]$resultType) {
    $method = $methods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
    $task = $method.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.Wait()
    return $task.Result
}
$directory = [System.IO.Directory]::CreateDirectory($OutputDirectory).FullName
$sampleRate = 44100
$frames = $sampleRate
$sourcePath = [System.IO.Path]::Combine($directory, 'tone.wav')
$writer = New-Object IO.BinaryWriter([IO.File]::Open($sourcePath,[IO.FileMode]::CreateNew))
try {
    $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
    $writer.Write([int](36 + 4 * $frames))
    $writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
    $writer.Write([int]16); $writer.Write([int16]1); $writer.Write([int16]2)
    $writer.Write([int]$sampleRate); $writer.Write([int](4 * $sampleRate))
    $writer.Write([int16]4); $writer.Write([int16]16)
    $writer.Write([Text.Encoding]::ASCII.GetBytes('data')); $writer.Write([int](4 * $frames))
    for ($i = 0; $i -lt $frames; $i++) {
        $writer.Write([int16](5000 * [Math]::Sin(2 * [Math]::PI * 440 * $i / $sampleRate)))
        $writer.Write([int16](3000 * [Math]::Sin(2 * [Math]::PI * 660 * $i / $sampleRate)))
    }
} finally { $writer.Dispose() }
$source = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($sourcePath)) ([Windows.Storage.StorageFile])
$folder = Await-Result ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($directory)) ([Windows.Storage.StorageFolder])
foreach ($ext in @('m4a', 'mp3')) {
    $profile = if ($ext -eq 'm4a') { [Windows.Media.MediaProperties.MediaEncodingProfile]::CreateM4a('High') }
        else { [Windows.Media.MediaProperties.MediaEncodingProfile]::CreateMp3('High') }
    $profile.Audio.SampleRate = $sampleRate
    $profile.Audio.ChannelCount = 2
    $profile.Audio.Bitrate = 128000
    $dest = Await-Result ($folder.CreateFileAsync("tone.$ext",'FailIfExists')) ([Windows.Storage.StorageFile])
    $converter = New-Object Windows.Media.Transcoding.MediaTranscoder
    $converter.HardwareAccelerationEnabled = $false
    $prepare = Await-Result ($converter.PrepareFileTranscodeAsync($source,$dest,$profile)) ([Windows.Media.Transcoding.PrepareTranscodeResult])
    if (!$prepare.CanTranscode) { throw "Transcoder: $($prepare.FailureReason)" }
    $progress = $methods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress`1' } | Select-Object -First 1
    $task = $progress.MakeGenericMethod([double]).Invoke($null,@($prepare.TranscodeAsync()))
    $task.Wait()
}
Get-ChildItem -LiteralPath $directory -File | Select-Object Name,Length
