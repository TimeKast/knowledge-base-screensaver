# Desarrollo

Código fuente del protector **Knowledge Base**: un bundle `.saver` de macOS (Swift, sin Xcode: se compila con `swiftc`) que carga,
en un `WKWebView` por monitor, las escenas de `web/` (TypeScript + three.js, empaquetadas con esbuild en un solo script clásico,
porque una página `file://` no carga módulos ES).

| Carpeta / archivo | Qué es |
| --- | --- |
| `KnowledgeBase/` | La vista del protector, la hoja de Opciones…, el lector de la carpeta de notas y el de la fuente de actividad |
| `web/` | `main.ts` (entrada), `build.mjs` (esbuild) y `src/`: escenas (`escenas/`), grafo de notas (`notas/`, `mapa/`) y su acomodo (`protector/`) |
| `tests/` | Pruebas de la lógica de las escenas (`node --test` con `tsx`) |
| `offline.html` | Página que se muestra si no hay escena que cargar |
| `knowledge-base.sh` | Instalador y actualizador que se baja con `curl` (ver README). Su URL en `main` es pública: no lo muevas |
| `build.sh`, `release.sh`, `VERSION` | Compilar y publicar una versión |

## Preparar

```bash
pnpm install
pnpm verify        # typecheck → pruebas → bundle web en build/web
```

## Compilar el protector (en una Mac)

```bash
bash build.sh      # genera build/Knowledge Base.saver (universal, firma ad-hoc) con las escenas dentro
```

Para probarlo, copia el bundle a `~/Library/Screen Savers/` y elígelo en Ajustes del Sistema → Protector de pantalla.
Si sigue corriendo el binario viejo: `killall legacyScreenSaver ScreenSaverEngine`. Si macOS lo bloquea, quita la cuarentena:
`xattr -dr com.apple.quarantine ~/Library/Screen\ Savers/Knowledge\ Base.saver`.

## Publicar una versión

1. Sube el número en `VERSION`.
2. `bash release.sh` arma `build/release/{Knowledge-Base.zip,SHA256SUMS,SHA256SUMS.sig}` (protector universal + `knowledge-base.sh`).
   Necesita la llave privada que firma `SHA256SUMS` (`KB_SAVER_RELEASE_KEY`); su mitad pública va fija en `knowledge-base.sh`. Nunca la subas al repo.
3. `bash release.sh --publish` crea el release en GitHub. Cada Mac instalada se actualiza sola en menos de un día: publica a propósito.

## Escenas por monitor

Los monitores se ordenan de izquierda a derecha (`frame.minX`) y la escena sale de `sceneForScreen` en `web/src/protector/scenes.ts`:
1 monitor `mapa`; 2 monitores `[mapa, tunel]`; 3 o más, ciclo `[ciudad, mapa, tunel]`. La miniatura de Ajustes carga `escena=mapa`.

En **Opciones…** (`KnowledgeBase/OptionsSheet.swift`) se elige la carpeta de notas (bookmark con alcance de sandbox), una fuente de
actividad opcional y el modo: **Automático** (la regla de arriba), **La misma escena en todos** o **Elegir por monitor**. Se guarda en
`ScreenSaverDefaults` del módulo `com.timekast.knowledge-base` y aplica la siguiente vez que arranca el protector.

## Fuente de actividad (opcional)

Una URL HTTPS con token de solo lectura que devuelve agentes, su salud y eventos recientes, sin nombres legibles: todo va por `activityRef`,
un hash que el protector recalcula de sus propios archivos. El formato y su validación están en `web/src/notas/activity.ts`;
`web/src/notas/feed-from-mapa.ts` es un productor de referencia.

## Ciclo de vida

Al detenerse (`stopAnimation` o la notificación `com.apple.screensaver.willstop`) se descarta el web view. En macOS Sonoma y posteriores
`legacyScreenSaver` sigue vivo después de cerrar el protector y consume GPU, por lo que, fuera de la vista previa, el proceso termina
(`exit(0)`) medio segundo después.

## Pendiente conocido

`build.sh --source console` y su rama en `KnowledgeBaseView.swift` son de una variante retirada (leía una consola local en `127.0.0.1:18473`).
La distribución usa siempre `folder`. Quitarla pide compilar y probar en una Mac.

Diagnóstico: `log show --predicate 'subsystem == "com.timekast.knowledge-base"' --last 10m`.
