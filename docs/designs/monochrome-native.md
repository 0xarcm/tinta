# Monochrome Native Design System (Tinta)

Copia portable del sistema visual de Tinta extraída de `src/renderer/styles.css`, `src/renderer/index.html` y `src/renderer/overlay.html`. Referencia de tono: utilidades de escritorio nativas sobrias (Apple / OpenAI / Wispr Flow). El cromo es monocromo; el color aparece únicamente cuando comunica un estado real (`grabando`, `error`, foco de teclado).

## 1. Principios de jerarquía

- **Un solo CTA primario por vista**: en Inicio, únicamente el botón `Dictar` usa `--primary` sólido. Cualquier control cercano (atajo, estilos, copiar, editar) debe quedar en plano neutro, hairline o segmented control elevado sin competir en relleno sólido.
- **Silencio en reposo**: cuando la app no está grabando, procesando ni en error, no muestra badges, puntos verdes ni textos de estado como «Listo» o «En reposo».
- **Útil arriba del pliegue (`960×640`)**: Inicio cabe completo sin scroll vertical (`592px` útiles tras la barra integrada de `48px`), priorizando `Dictar`, atajo clicable, selector de estilo, **Último dictado** y las 2 entradas más recientes.
- **Ajustes nativos por plataforma**: controles exclusivos de SO filtrados con `data-os="win"` / `data-os="linux"`. Los metadatos técnicos de diagnóstico viven en un desplegable colapsado por defecto.
- **Contraste por superficie**: dentro de una tarjeta `--surface` los botones secundarios se elevan con `--elevated`; dentro de `--canvas` con borde hairline los botones `--surface` marcan acción sin ruido.

## 2. Tokens exactos (`styles.css`)

### Tema claro (`:root`)

| Token | Valor | Uso |
|---|---|---|
| `--primary` | `#0a0a0a` | CTA primario, switch activo, borde de tarjeta seleccionada |
| `--on-primary` | `#ffffff` | Texto/icono sobre `--primary` |
| `--canvas` | `#ffffff` | Fondo base de ventana, barra superior y tarjetas planas |
| `--surface` | `#f5f5f5` | Superficie neutra (botones secundarios, pista segmented, banners) |
| `--surface-hover` | `#ebebeb` | Hover de botones secundarios |
| `--elevated` | `#ffffff` | Segmento activo, keycaps (`kbd`) |
| `--hairline` | `rgba(0, 0, 0, 0.08)` | Separadores, bordes suaves, línea inferior de título |
| `--hairline-strong` | `rgba(0, 0, 0, 0.16)` | Bordes de inputs, tarjetas protagonistas, `kbd` |
| `--ink` | `#0a0a0a` | Texto principal |
| `--charcoal` | `#2e2e30` | Texto secundario de controles y diálogos |
| `--graphite` | `#525256` | Navegación inactiva, descripciones, iconos de barra |
| `--meta` | `#6e6e73` | Metadatos, ayudas, kickers, marcas de tiempo |
| `--mute` | `#86868b` | Placeholders y puntos inactivos de vista previa |
| `--focus-ring` | `#0066cc` | Anillo `:focus-visible` (`2px solid`, offset `2px`) |
| `--ok-fg` | `#15803d` | Texto de confirmación de prueba API |
| `--rec-dot` | `#e5484d` | Punto de grabación activa |
| `--err-fg` | `#b42318` | Texto e icono de error real |
| `--err-bg` | `#fef3f2` | Fondo de aviso de error |
| `--err-border` | `#f3c6c2` | Borde de aviso de error |
| `--switch-off` | `rgba(0, 0, 0, 0.16)` | Pista del switch apagado |
| `--switch-on` | `#0a0a0a` | Pista del switch encendido |
| `--switch-thumb` | `#ffffff` | Tirador circular del switch |
| `--scroll-thumb` | `rgba(0, 0, 0, 0.16)` | Scrollbar fino en reposo |
| `--scroll-thumb-hover` | `rgba(0, 0, 0, 0.30)` | Scrollbar fino en hover |
| `--shadow-seg` | `0 1px 2px rgba(0, 0, 0, 0.08), 0 0 1px rgba(0, 0, 0, 0.06)` | Segmento activo |
| `--shadow-lift` | `0 8px 24px rgba(0, 0, 0, 0.08), 0 1px 3px rgba(0, 0, 0, 0.05)` | Toasts, modales y diálogos |

### Tema oscuro (`:root[data-theme="dark"]`)

| Token | Valor | Uso |
|---|---|---|
| `--primary` | `#f5f5f5` | CTA primario, switch activo, borde de tarjeta seleccionada |
| `--on-primary` | `#0a0a0a` | Texto/icono sobre `--primary` |
| `--canvas` | `#0d0d0d` | Fondo base de ventana, barra superior y tarjetas planas |
| `--surface` | `#171718` | Superficie neutra |
| `--surface-hover` | `#222224` | Hover de botones secundarios |
| `--elevated` | `#28282a` | Segmento activo, keycaps (`kbd`) |
| `--hairline` | `rgba(255, 255, 255, 0.09)` | Separadores y bordes suaves |
| `--hairline-strong` | `rgba(255, 255, 255, 0.18)` | Bordes de inputs, tarjetas protagonistas, `kbd` |
| `--ink` | `#f5f5f5` | Texto principal |
| `--charcoal` | `#d6d6da` | Texto secundario |
| `--graphite` | `#a8a8af` | Navegación inactiva, descripciones, iconos |
| `--meta` | `#8e8e96` | Metadatos, ayudas, kickers |
| `--mute` | `#76767d` | Placeholders y puntos inactivos |
| `--focus-ring` | `#60a5fa` | Anillo `:focus-visible` |
| `--ok-fg` | `#4ade80` | Texto de confirmación de prueba API |
| `--rec-dot` | `#ff5c5c` | Punto de grabación activa |
| `--err-fg` | `#ff9b91` | Texto e icono de error |
| `--err-bg` | `#241312` | Fondo de aviso de error |
| `--err-border` | `#552623` | Borde de aviso de error |
| `--switch-off` | `rgba(255, 255, 255, 0.18)` | Pista del switch apagado |
| `--switch-on` | `#f5f5f5` | Pista del switch encendido |
| `--switch-thumb` | `#0a0a0a` | Tirador circular del switch |
| `--scroll-thumb` | `rgba(255, 255, 255, 0.18)` | Scrollbar fino en reposo |
| `--scroll-thumb-hover` | `rgba(255, 255, 255, 0.32)` | Scrollbar fino en hover |
| `--shadow-seg` | `0 1px 2px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.06)` | Segmento activo |
| `--shadow-lift` | `0 10px 30px rgba(0, 0, 0, 0.5)` | Toasts, modales y diálogos |

### Tipografía, radios y movimiento

- **Familia**: `"OpenAI Sans", "Söhne", "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif` con `font-feature-settings: "calt" 1, "liga" 1` (y `"tnum" 1` en contadores/overlay).
- **Escala base**: cuerpo `400 14.5px / 1.5`, tracking `-0.01em`; títulos de vista `22px / 600 / -0.02em`; último dictado `18px / 400 / 1.46 / -0.015em`; títulos de tarjeta `15.5px / 600`; controles `13-13.5px / 500`; metadatos y kickers `12px`.
- **Radios**: `--radius-xs: 5px` (código inline, `kbd`), `7px` (nav items, select discreto), `8px` (inputs, selects, textareas), `--radius-card: 10px` (tarjetas y avisos), `--radius-pill: 9999px` (botones, chips, segmented track, switches, cápsula).
- **Ritmo y movimiento**: `--ease: cubic-bezier(0.22, 1, 0.36, 1)`, `--dur: 150ms`, `--titlebar-h: 48px`. Animaciones desactivadas automáticamente con `prefers-reduced-motion: reduce`.

## 3. Componentes clave

### Barra superior y título integrado (`index.html`, `main.js`)
- Altura fija `48px` (`--titlebar-h`), borde inferior `1px solid var(--hairline)`, fondo `--canvas`.
- En Windows: `titleBarStyle: 'hidden'` con `titleBarOverlay` sincronizado con el tema (`#ffffff` / `#111111` en claro; `#0d0d0d` / `#f5f5f5` en oscuro).
- Arrastre con `-webkit-app-region: drag` en `.top-nav` y `no-drag` en enlaces/botones/nav. En Windows se reserva `padding-right: 148px` para los botones nativos de ventana.
- Contenido mínimo: marca (`22×22` icono + `Tinta`), 4 enlaces (`Inicio`, `Estilos`, `Historial`, `Ajustes`), indicador temporal de guardado, `#topStatus` **oculto en reposo**, icono `?` de atajos e icono único de luna/sol para tema.

### Inicio compacto y jerarquía de CTA
- Fila principal (`.home-bar`):
  1. Un único botón primario (`#talkBtn`, `36px`, pill `--primary`).
  2. Atajo global mostrado una sola vez (`#homeKeyBtn`) como `<kbd>` clicable que entra en captura de teclas.
  3. Segmented control de estilos (`.segmented`): pista `--surface` con borde `--hairline`; el segmento activo usa `--elevated` + `--shadow-seg`, nunca relleno sólido `--primary`.
- Subfila (`.home-subrow`): pista de uso corta (`Doble toque para manos libres · Esc cancela`) a la izquierda y selector discreto de modelo (`.select-quiet`) a la derecha.
- **Último dictado** (`.latest-card`): fondo `--canvas`, borde `1px solid var(--hairline-strong)`, texto `18px`, acciones `Copiar`, `Editar` (inline con `Enter` y auto-diccionario), `Pegar` y `Ver original`.
- **Recientes**: hasta 2 filas compactas de una línea con `Copiar`, `Editar` y `Pegar`.

### Switches monocromos (Ajustes)
- Reemplazan todos los `<input type="checkbox">` nativos visibles.
- Input nativo oculto accesible (`opacity: 0; position: absolute`), conservando navegación por teclado y `:focus-visible` sobre `.switch-track`.
- Pista `38×22px`, radio `9999px`, fondo `--switch-off` -> `--switch-on` (`160ms`).
- Tirador `18×18px` circular (`--switch-thumb`), sombra `0 1px 2px rgba(0, 0, 0, 0.22)`, `translateX(16px)` al activarse (`170ms`).

### Scrollbar fino
- Ancho/alto `8px`, pista transparente, thumb `--scroll-thumb` con `border: 2px solid transparent; background-clip: content-box` y hover `--scroll-thumb-hover`.

### Cápsula flotante tipo Dynamic Island (`overlay.html`, `overlay.js`)
- Ventana transparente de `228×56px`, únicamente centrada arriba (`top-center`) o abajo (`bottom-center`), `alwaysOnTop: true`, `focusable: false`, `ignoreMouseEvents: true`.
- Altura de cápsula `34px`, radio `9999px`, morfing de ancho `220ms cubic-bezier(0.22, 1, 0.36, 1)`.
  - Claro: fondo `#ffffff`, borde `1px solid rgba(0, 0, 0, 0.09)`, sombra `inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 10px 26px rgba(0, 0, 0, 0.14), 0 2px 5px rgba(0, 0, 0, 0.06)`.
  - Oscuro: fondo `#0a0a0a`, borde `1px solid rgba(255, 255, 255, 0.13)`, sombra `inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 12px 30px rgba(0, 0, 0, 0.56), 0 2px 6px rgba(0, 0, 0, 0.35)`.
- Estados:
  - **Grabando (`rec`)**: `138×34px`, punto de `6px` (`#e5484d` claro / `#ff5c5c` oscuro), 9 barras de `2px` interpoladas exponencialmente sobre `tinta:level`, contador tabular `0:04`.
  - **Procesando (`busy`)**: `108×34px`, spinner de `13px` (`border: 1.7px`) y etiqueta `Puliendo`.
  - **Listo (`done`)**: `100×34px`, check SVG de `13px` y etiqueta `Pegado`.
  - **Error (`error`)**: `width: auto` (`min 124px`, `max 204px`), borde y texto rojos contenidos (`#b42318` claro / `#ff8a80` oscuro), icono de alerta y causa corta.
- Eficiencia: `cancelAnimationFrame` inmediato al ocultarse o salir de `rec`. 0 bucles `rAF` en reposo, `busy`, `done`, `error` y `prefers-reduced-motion`.

## 4. Patrones prohibidos

- No mostrar badges de estado en reposo (`● Listo`, `● En reposo`, `Comprobando...`).
- No usar degradados decorativos de marketing, orbes naranjas/violetas ni banners hero que empujen el contenido bajo el pliegue.
- No poner más de un CTA sólido `--primary` en la misma vista ni hacer que un chip o tab activo compita en negro/blanco sólido con el botón primario.
- No usar checkboxes HTML sin estilizar en Ajustes ni duplicar el selector de tema (un único icono luna/sol en la barra superior).
- No exponer etiquetas técnicas de diagnóstico (`winmm`, `WH_KEYBOARD_LL`, `uinput`, `evdev`) fuera de `Diagnóstico y herramientas` ni mostrar acciones de otro SO (`udev` en Windows, `0600` en Windows, detector post-pegado Win32 en Linux).
- No usar iconos genéricos de IA (estrellas, chispas, varitas mágicas) ni texto largo tipo «Escuchando...» dentro de la cápsula flotante.
- No ejecutar animaciones continuas ni bucles `requestAnimationFrame` cuando la ventana o la píldora están en reposo.
- No usar guiones largos (`—`) en copy de interfaz ni sombras difusas en tarjetas planas.

## 5. Equivalencias para Jetpack Compose (Android)

| Concepto web (Tinta desktop) | Equivalente en Jetpack Compose |
|---|---|
| `:root` / `data-theme="dark"` | `lightColorScheme(...)` y `darkColorScheme(...)` monocromos dentro de `TintaTheme` (Material 3 sin `dynamicColor`) |
| `--canvas` / `--surface` / `--elevated` | `background`, `surfaceVariant`, `surfaceContainerHigh` |
| `--hairline` / `--hairline-strong` | `BorderStroke(1.dp, color.copy(alpha = 0.08f / 0.16f))` (`0.09f / 0.18f` en oscuro) |
| CTA primario único (`36px` pill) | `Button(shape = CircleShape, colors = buttonColors(containerColor = primary, contentColor = onPrimary))` |
| Segmented control (`.segmented`) | `Row` en `CircleShape` (`surfaceVariant`) con item activo en `surfaceContainerHigh` + `shadow(1.dp, CircleShape)` |
| Switch monocromo (`38×22px`) | `Switch` con `SwitchDefaults.colors(checkedTrackColor = primary, checkedThumbColor = onPrimary, uncheckedTrackColor = hairlineStrong)` o componente custom `38.dp × 22.dp` |
| Barra integrada `48px` | `TopAppBar` con `enableEdgeToEdge()`, altura compacta y `IconButton` de tema sin texto |
| Cápsula Dynamic Island (`34px`) | Overlay/Bottom bar `Surface(shape = CircleShape, shadowElevation = 10.dp)` con `animateDpAsState` en ancho y `Canvas` de 9 barras animado solo cuando `phase == Phase.Rec` |
| Foco y accesibilidad | `Modifier.semantics` + `contentDescription` en iconos y `LocalDensity`/tamaños táctiles >= `48.dp` en Android |
| Transiciones y `reduced-motion` | `tween(durationMillis = 150, easing = CubicBezierEasing(0.22f, 1f, 0.36f, 1f))` respetando `Settings.Global.ANIMATOR_DURATION_SCALE` |
