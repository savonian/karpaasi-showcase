param([Parameter(ValueFromRemainingArguments=$true)][string[]]$Tasks)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$localTools = Join-Path $PSScriptRoot '.toolchain'
if (!(Test-Path Env:JAVA_HOME) -and (Test-Path "$localTools/jdk21")) {
    $env:JAVA_HOME = (Get-ChildItem "$localTools/jdk21" -Directory | Select-Object -First 1).FullName
}
if (!(Test-Path Env:ANDROID_HOME) -and (Test-Path "$localTools/sdk")) {
    $env:ANDROID_HOME = (Resolve-Path "$localTools/sdk").Path
}
if (Test-Path "$localTools/gradle-cache") {
    $env:GRADLE_USER_HOME = Join-Path $localTools 'gradle-cache'
    $env:ANDROID_USER_HOME = Join-Path $localTools 'android-user'
}
if (!$Tasks) { $Tasks = @(':app:testDebugUnitTest', ':app:assembleDebug') }
& "$PSScriptRoot/gradlew.bat" @Tasks --console=plain
exit $LASTEXITCODE
