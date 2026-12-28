# Arquitectura de Tinta

Este documento resume cómo está organizada Tinta para mantener un consumo mínimo en reposo y facilitar una futura versión **Android** o un port nativo a **Blood**.

## Capas

```text
src/shared/         Lógica pura y contratos (sin Node, Electron ni DOM)
  core.js           Marca, presets de limpieza, esquema de configuración, estados, filtros y cuota
  spanish-nlp.js    Reglas de castellano, comandos de voz, diccionario, atajos y filtro de alucinaciones
  keymap.js         Conversión entre códigos de navegador, evdev, Portal XDG y Electron

src/main/           Adaptadores de sistema y orquestación (Electron)
  main.js           Coordinador de ciclo de vida, ventana, bandeja, overlay e IPC
  config-store.js   Persistencia atómica (0600) con tolerancia a BOM UTF-8
  audio-service.js  Captura PCM 16 kHz mono (PipeWire, PulseAudio, ALSA; WebAudio/WinMM en Windows) y VAD local
  hotkey-service.js Atajos globales (evdev, Portal XDG, Electron)
  linux-platform.js Portapapeles e inyección (/dev/uinput, wtype, dotool, ydotool, xdotool)
  win-platform.js   Hook WH_KEYBOARD_LL, listado WinMM y envío de teclas en Windows
  stt-service.js    Cliente HTTP/CLI de transcripción (Groq, OpenAI compatible, Whisper local)
  llm-service.js    Cliente HTTP de limpieza con presets compartidos

src/renderer/       Capa visual fina (sin lógica de negocio ni acceso a Node)
  index.html        Estructura semántica y CSP estricto
  styles.css        Tokens de DESIGN.md, contraste WCAG AA y estados explícitos
  app.js            Renderizado de estado, atajos internos y control de animación
  overlay.html/.js  Píldora flotante independiente para estados activo y error
```

## Principios de eficiencia en reposo

- **Sin `requestAnimationFrame` en reposo:** tanto el canvas de onda principal (`app.js`) como la píldora (`overlay.js`) detienen el bucle en cuanto el estado es `idle` o `error`, la pestaña queda oculta (`document.hidden`) o `prefers-reduced-motion: reduce` está activo.
- **Espera orientada a eventos en atajos globales:**
  - En Linux (`native/tinta-helper.c`), `poll()` bloquea hasta recibir `POLLIN` con timeout de `1000 ms` (sin spin-wait).
  - En Windows (`src/main/win-platform.js`), el hook `WH_KEYBOARD_LL` dispara un `AutoResetEvent` desde C# en vez de hacer polling cada `6 ms`.
- **Sin dependencias npm en runtime:** la app funciona con APIs nativas de Node/Electron (`fetch`, `FormData`, `node:test`).

## Preparación para Android

El núcleo puro en `src/shared/` define exactamente los contratos de datos y reglas de texto que necesita un cliente Android:

1. **Datos y estado:** portar `DEFAULT_CFG`, `CLEANUP_PRESETS`, `PHASES` (`idle | rec | busy | error`) y los modelos de historial/diccionario/atajos a `data class` en Kotlin.
2. **Reglas de castellano:** `spanish-nlp.js` no usa APIs de navegador ni de Node; se puede portar directamente a Kotlin/Regex Unicode (`\p{L}`, `\p{N}`) o reutilizar en una capa compartida si se opta por un motor JS/Wasm embebido.
3. **Adaptadores Android:**
   - Captura: `AudioRecord` (PCM 16 kHz mono, 16-bit LE) + `analyzeAudioEnergy` para cortar silencio antes de subir audio.
   - Entrada: `InputMethodService` (teclado propio con botón de dictado) o `AccessibilityService` opcional, evitando cualquier servicio en segundo plano con polling continuo.
   - Secretos: `Android Keystore` / `EncryptedSharedPreferences` en lugar de archivo JSON plano.
   - Red: `HttpURLConnection` u OkHttp reutilizando los mismos endpoints `audio/transcriptions` (`verbose_json`) y `chat/completions`.

## Preparación para Blood (`anomalyco/blood`)

[Blood](https://github.com/anomalyco/blood) está en etapa pre-alpha, con compilación nativa y WebAssembly y una librería `pkg/ui` propia aún en evolución. El mejor enfoque incremental es:

1. **Empezar por el núcleo (`tinta-core` en Blood):** portar `core.js`, `spanish-nlp.js` (normalización Unicode, diccionario por longitud, filtro de alucinaciones, energía/VAD) y las pruebas de `tests/*.test.js` aprovechando `blood test` y el modelo de ownership sin GC.
2. **Compilar a binario CLI o Wasm** antes de tocar la UI: el binario nativo puede sustituir tanto a `tinta-helper` como al pipeline de audio/STT/LLM desde cualquier frontend ligero.
3. **Esperar a estabilizar `pkg/ui` en Windows y Linux** antes de migrar la ventana principal y el overlay, manteniendo los tokens de `DESIGN.md` como especificación única entre plataformas.
