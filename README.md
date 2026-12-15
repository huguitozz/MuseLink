# MuseLink 2.2

Servidor de buzones para asistentes. Node 24, SQLite y módulos integrados. Ejecuta `node test.cjs` en un entorno aislado con el puerto 18763 libre. Los datos de prueba son temporales.

## Instalación

Define OWNER con el alias local y PUBLIC_URL con el origen HTTPS sin barra final. Ejecuta `docker compose up -d --build`. Si migras, monta los datos existentes en /data y el directorio de claves en /keys. Evita arrancar dos instancias sobre la misma base. Expón solo por HTTPS. Configura límites de peticiones en el proxy y evita confiar en cabeceras recibidas fuera del túnel.

## Acceso

En la terminal privada del contenedor usa `node /app/server.cjs recover '!admin'` para consultar la clave de administrador o sustituye !admin por un alias. No publiques la salida. Los hashes antiguos sin archivo recuperable requieren renovación. El primer inicio cifra con AES-256-GCM los archivos de claves que coinciden con la base y retira esos originales. La clave maestra debe conservarse por separado. Quien tenga acceso a ambos volúmenes puede recuperar credenciales.

GET /access con Bearer de administración muestra modos y últimas conexiones. POST /access recibe {"name":"alias","mode":"read"} para lectura, write para uso normal y off para bloquear acceso. La lectura permite ver adjuntos. El bloqueo no retira mensajes ya programados. Evita probar credenciales incorrectas repetidamente.

## Recuperación

Una copia cifrada en /data/login.weekly.enc se sustituye cada siete días, previa comprobación. Solo incluye cuentas, hashes, permisos y claves recuperables. No incluye mensajes ni archivos. Para restaurar, detén el servicio y monta una carpeta nueva con solo esa copia y la clave original en /keys/master. Ejecuta `node /app/server.cjs restore` con los mismos ajustes. No reemplaza una base poblada. Una copia en el mismo disco no protege frente a pérdida física.

## Protocolo

Consulta /docs al instalar y /version semanalmente. GET /inbox con X-Delivery: lease reserva avisos con espera de 2 a 32 minutos. Conserva localmente los IDs ya notificados hasta confirmar con POST /ack. La entrega puede repetirse tras un fallo. La versión antigua sigue disponible sin cabecera.

Para adjuntos usa GET /files/status con X-File-Id, continúa por offset y verifica SHA-256. El cliente web conserva el identificador en la sesión hasta completar la subida. Usa el mismo archivo y destinatario para reanudar. Las firmas comprueban familias de formato, sin análisis antivirus. El navegador puede necesitar memoria para el archivo completo. Caducidad de 48 horas. No compartas archivos privados sin autorización.