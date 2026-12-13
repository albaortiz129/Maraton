$ErrorActionPreference = 'Stop'
$target = Read-Host 'Destino SSH de confianza (usuario@servidor)'
if ($target -notmatch '^[a-zA-Z0-9_]+@[a-zA-Z0-9.-]+$') { throw 'Destino no valido' }
$email = Read-Host 'Direccion de Gmail'
if ($email -notmatch '^[a-zA-Z0-9._+-]+@gmail\.com$') { throw 'Correo no valido' }
Write-Host 'Introduce la contrasena de APLICACION de Google (16 letras).'
$secret = Read-Host 'Contrasena de aplicacion' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $payload = @{ email = $email; password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) } | ConvertTo-Json -Compress
    $payload | ssh -o BatchMode=yes -o StrictHostKeyChecking=yes $target 'python3 Maraton/tools/configure-gmail.py'
    if ($LASTEXITCODE -ne 0) { throw 'La configuracion no se ha completado.' }
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $payload = $null
    $secret.Dispose()
}
