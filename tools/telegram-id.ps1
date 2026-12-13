$ErrorActionPreference = 'Stop'
$code = [guid]::NewGuid().ToString('N').Substring(0,12)
Write-Host "Envia este mensaje en privado a tu bot (no a BotFather): $code"
$secret = Read-Host 'Despues pega el token de BotFather aqui y pulsa Enter (no se mostrara)' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ($token -notmatch '^\d+:[a-zA-Z0-9_-]+$') { throw 'Formato incorrecto' }
    $result = Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/getUpdates" -MaximumRedirection 0 -TimeoutSec 15
    foreach ($update in $result.result) {
        $m = $update.message
        if ($m.chat.type -eq 'private' -and $m.from.id -eq $m.chat.id -and $m.text -ceq $code) {
            Write-Host "MARATON_TELEGRAM_CHAT_ID=$($m.chat.id)"
            return
        }
    }
    Write-Host 'No se encontro el mensaje. Repite el proceso con el nuevo codigo.'
} catch {
    Write-Host 'No se pudo consultar Telegram. Comprueba el token y la conexion.'
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    $token = $null
}
