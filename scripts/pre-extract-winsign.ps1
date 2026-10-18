# Pre-extract winCodeSign archives to handle Windows symlink permission issues
$cacheDir = "C:\Users\123\AppData\Local\electron-builder\Cache\winCodeSign"

Get-ChildItem "$cacheDir\*.7z" -ErrorAction SilentlyContinue | ForEach-Object {
    $hash = [System.IO.Path]::GetFileNameWithoutExtension($_.Name)
    $extractDir = Join-Path $cacheDir $hash
    $extractedDir = "$extractDir-extracted"

    if (-not (Test-Path "$extractDir\rcedit-x64.exe")) {
        Write-Host "Extracting $($_.Name)..."
        & "E:\music player\electron-v2\node_modules\.pnpm\7zip-bin@5.2.0\node_modules\7zip-bin\win\x64\7za.exe" x $_.FullName "-o$extractedDir" -y 2>$null

        # Create placeholder files for darwin symlinks that can't be created on Windows
        $darwinCrypto = Join-Path $extractedDir "darwin\10.12\lib\libcrypto.dylib"
        $darwinSsl = Join-Path $extractedDir "darwin\10.12\lib\libssl.dylib"
        if ((Test-Path (Split-Path $darwinCrypto -Parent)) -and (-not (Test-Path $darwinCrypto))) {
            New-Item -ItemType File -Path $darwinCrypto -Force | Out-Null
            New-Item -ItemType File -Path $darwinSsl -Force | Out-Null
        }

        # Move extracted content to the final directory
        if (Test-Path $extractDir) { Remove-Item $extractDir -Recurse -Force }
        Move-Item $extractedDir $extractDir -Force
        Write-Host "Done: $hash"
    } else {
        Write-Host "Already extracted: $hash"
    }
}
