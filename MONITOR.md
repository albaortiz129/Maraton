# Monitor externo de Maratón

Ejecutar en otro equipo encendido, preferiblemente en otra red. No necesita acceso a SQLite ni puertos entrantes. El proceso de Docker sigue atendiendo los comandos de Telegram. El monitor solo envía mensajes y no consume las actualizaciones del bot.

1. Instalar PHP CLI 8.2 o posterior con HTTPS, certificados de confianza y mbstring. Copiar estos archivos manteniendo su estructura: `tools/monitor-maraton.php`, `docker/telegram.php` y `admin.php`. No copiar la base de datos.
2. Configurar en el entorno privado de la tarea, fuera del repositorio, `MARATON_PUBLIC_URL` (por ejemplo `https://padillabox-maraton.duckdns.org`), `MARATON_TELEGRAM_CHAT_ID`, `MARATON_TELEGRAM_TOKEN` y `MARATON_MONITOR_DIR` (directorio persistente privado con permisos de escritura). Usar el mismo chat privado. Si se usa un bot distinto, iniciarlo antes en Telegram. No escribir el token en la línea de comandos.
3. Ejecutar `php /ruta/Maraton/tools/monitor-maraton.php` una vez. Debe indicar «Maratón disponible». Programar esa misma orden cada minuto, con las variables anteriores, en el planificador del segundo equipo.

Comprueba `/api.php?action=health`. Tres fallos consecutivos generan un aviso y la primera respuesta correcta posterior genera otro. Una caída de red o del dominio también puede provocar la alerta. Si el monitor pierde Internet, no podrá enviar mensajes hasta recuperar la conexión.
