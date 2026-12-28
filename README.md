<div align="center">
  <img src="src/assets/icon.svg" width="64" height="64" alt="Tinta">
  <h1>Tinta</h1>
  <p>Del habla al papel, en castellano.</p>
  <p><a href="https://github.com/0xarcm/tinta/releases/latest"><strong>Descargar última versión</strong></a></p>
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/preview-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/preview-light.png">
    <img src="docs/assets/preview-light.png" alt="Ventana principal de Tinta" width="840">
  </picture>
</p>

<p align="center">
  <img src="docs/assets/pill-dark.png" alt="Píldora flotante de Tinta durante el dictado" width="220">
</p>

---

Dictado por voz ligero para Windows y Linux: mantén un atajo global, habla con naturalidad y suelta para pegar el texto limpio donde esté el cursor.

- **Pensado para castellano:** tildes, `ñ`, signos `¿?` y `¡!`, eliminación de muletillas, coma decimal opcional y 5 perfiles claros (`Limpio`, `Formal`, `Apuntes`, `Prompt IA`, `Personalizado`).
- **Diccionario vivo y atajos:** enseña nombres propios con edición inline en un clic (`Enter` guarda y copia con `Deshacer`) o activa el aprendizaje discreto tras pegar en Windows.
- **Modo comandos por voz:** di «Oye Tinta, hazlo más formal» o «Tinta, resume esto» sin escucha en segundo plano. Solo se procesa el audio que tú dictas.
- **Ligero en reposo:** interfaz monocroma sin ruido, cápsula flotante compacta arriba o abajo al centro y espera orientada a eventos en los atajos globales.

## Instalación

### Windows
1. Descarga `Tinta-Setup-*.exe` (o el portátil `Tinta-*-win.zip`) desde [Releases](https://github.com/0xarcm/tinta/releases/latest).
2. Abre Tinta, añade tu clave gratuita de [Groq](https://console.groq.com/keys) (o un servidor HTTP compatible con OpenAI en Ajustes) y dicta desde cualquier app.

### Linux
1. Descarga `Tinta-*.AppImage` desde [Releases](https://github.com/0xarcm/tinta/releases/latest) y dale permiso de ejecución:
   ```bash
   chmod +x Tinta-*.AppImage
   ./Tinta-*.AppImage
   ```
2. Añade tu clave gratuita de [Groq](https://console.groq.com/keys) (o un servidor HTTP compatible con OpenAI en Ajustes).

## Atajos

| Acción | Atajo | Alcance |
|---|---|---|
| Mantener para dictar | `Ctrl izq + Alt izq` *(configurable)* | Global |
| Manos libres | Doble toque del atajo global | Global |
| Cancelar dictado | `Esc` | Global |
| Copiar último dictado | `Ctrl + Mayús + C` | Ventana |
| Buscar en historial | `Ctrl + K` | Ventana |
| Cambiar de vista | `Ctrl + 1`–`4` | Ventana |
| Ver guía de atajos | `?` | Ventana |

## Privacidad

Tu historial, diccionario, atajos y claves se guardan únicamente en tu equipo (`~/.config/tinta/tinta-data.json`).
No hay telemetría ni escucha continua: el micrófono solo se abre mientras mantienes el atajo o pulsas **Dictar**.

<details>
<summary>Detalles técnicos, permisos en Linux y compilación desde fuente</summary>

### Permisos opcionales en Linux (Wayland / `uinput`)
En Wayland, el atajo global nativo y el pegado directo con `tinta-helper` usan `/dev/input` y `/dev/uinput`. En Ajustes > **Diagnóstico y herramientas** puedes copiar los comandos exactos, o aplicarlos manualmente:

```bash
sudo usermod -aG input "$USER"
echo 'KERNEL=="uinput", MODE="0660", GROUP="input", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/99-tinta-uinput.rules
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Reinicia sesión para que el grupo `input` surta efecto.

### Estructura del proyecto
- `src/shared/`: lógica pura desacoplada (`core.js`, `spanish-nlp.js`, `keymap.js`).
- `src/main/`: ciclo de vida de Electron, captura de audio, atajos globales, clientes STT/LLM y persistencia atómica.
- `src/renderer/`: interfaz web local y píldora flotante independiente.
- `native/tinta-helper.c`: helper nativo en C para `evdev`/`uinput` en Linux.

Más detalles en [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) y [`DESIGN.md`](DESIGN.md).

### Pruebas y compilación desde fuente
```bash
# Ejecutar tests unitarios (Node 22+)
node --test tests/*.test.js

# Arrancar en desarrollo
npm start

# Empaquetar Windows (requiere electron y electron-builder)
npx electron-builder --win nsis zip --x64 --publish never

# Empaquetar Linux AppImage (requiere gcc, librsvg2-bin, python3, squashfs-tools)
bash scripts/build-appimage.sh
```

</details>

---

Publicado bajo licencia [MIT](LICENSE). Inspirado en [Voxa](https://github.com/bennettc1213/voxa).
