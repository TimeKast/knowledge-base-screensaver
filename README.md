# Knowledge Base — protector de pantalla

Un protector de pantalla para macOS que convierte **tus notas en Markdown** (por ejemplo, una bóveda de Obsidian o una wiki personal con `[[enlaces]]`) en tres escenas vivas:

- **Mapa**: tus notas como una galaxia de puntos conectados.
- **Ciudad**: cada grupo de notas relacionadas es un barrio de torres de luz, sobre una isla flotando en el espacio.
- **Túnel**: un viaje por la línea del tiempo de tus notas, con hilos de luz entre las que se enlazan.

Todo ocurre en tu Mac: el protector lee la carpeta que tú eliges, no sube nada a ningún lado y no dibuja el texto de tus notas.

## Instalar

Requiere macOS 14 (Sonoma) o más reciente. En la Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/TimeKast/knowledge-base-screensaver/main/knowledge-base.sh | bash
```

Luego abre **Ajustes del Sistema → Protector de pantalla**, elige **Knowledge Base**, pulsa **Opciones…** y escoge la carpeta con tus notas. Ahí mismo eliges qué escena va en cada monitor, o la misma en todos.

Para verlo de inmediato: `open -a ScreenSaverEngine`.

## Actualizaciones

Se actualiza solo: una vez al día revisa si hay una versión nueva, verifica su checksum (SHA256) y la instala. El registro queda en `~/Library/Logs/KnowledgeBase/updater.log`.

## Desinstalar

```bash
~/Library/Application\ Support/KnowledgeBase/knowledge-base.sh uninstall
```

Tus notas no se tocan.

## Qué lee de tus notas

Por cada archivo `.md`: el nombre, el título, los enlaces (`[[nota]]`, `[[nota|alias]]`, `[texto](otra.md)`), y del frontmatter `type`, `created`, `tags` y `aliases`. Con eso arma el grafo. Ignora `.obsidian/`, `.git/` y `node_modules/`.

---

**English** — A macOS screensaver that turns your Markdown notes (Obsidian vault, personal wiki with `[[links]]`) into three living scenes. Install with the command above (macOS 14+), then pick your notes folder in System Settings → Screen Saver → Knowledge Base → Options…. It updates itself daily (SHA256-verified). Everything stays on your Mac.

## Código fuente

El código del protector vive en este repo. Cómo compilarlo, probarlo y publicar una versión: [DEVELOPMENT.md](DEVELOPMENT.md).
