# Demo aislada del panel

La demo usa datos ficticios en memoria; no conecta con Renfe, Telegram, Langfuse ni Postgres. Desde la raíz del repositorio:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @rodalies-radar/web build
$env:DEMO_PORT = '4183'
$env:DEMO_MODE = 'down' # normal, down, empty o error
node scripts/dashboard-demo.mjs
```

Abre `http://127.0.0.1:4183/`. El token ficticio para feedback y revisión es `demo`. Detén el servidor con Ctrl+C. El puerto se puede cambiar con `DEMO_PORT`.

Para comprobar automáticamente las cuatro vistas en Edge headless, en otra terminal y con la demo abierta:

```powershell
$env:DEMO_PORT = '4183'
node scripts/verify-dashboard-demo.mjs
```

El script reinicia el estado de la fixture, comprueba vista móvil y escritorio, desbordamiento, feed 503, token, feedback, revisión, vacío y refresco fallido. Guarda capturas en `%TEMP%\rodalies-dashboard-evidence`; usa el puerto CDP 19337, configurable con `DEMO_CDP_PORT`. No toca el servicio activo del bot.
