# SPEC.md — Arquitectura v1.5.0: Optimización Integral, Compresión por Objetivo, Cola Asíncrona Local y Diff Visual con Imágenes

**Proyecto:** iCanScan Studio  
**Estado:** Propuesta Técnica y de UX (Pre-implementación)  
**Versión objetivo:** `1.5.0`

---

## Tabla de Contenidos

1. [Auditoría de Código Muerto, Archivos Obsoletos y Redundancias](#1-auditoría-de-código-muerto-archivos-obsoletos-y-redundancias)
2. [Optimizaciones de Rendimiento y Calidad de Código](#2-optimizaciones-de-rendimiento-y-calidad-de-código)
3. [Rediseño del Motor de Compresión PDF (`Lossless`, Re-compresión y `Target MB`)](#3-rediseño-del-motor-de-compresión-pdf-lossless-re-compresión-y-target-mb)
4. [Arquitectura Asíncrona Local: Progreso Real, Persistencia entre Pestañas y Guardián de Concurrencia](#4-arquitectura-asíncrona-local-progreso-real-persistencia-entre-pestañas-y-guardián-de-concurrencia)
5. [Rediseño de Document & Diff: Manuales con Imágenes y Reducción de Carga Cognitiva](#5-rediseño-de-document--diff-manuales-con-imágenes-y-reducción-de-carga-cognitiva)
6. [Plan de Ejecución por Fases](#6-plan-de-ejecución-por-fases)

---

## 1. Auditoría de Código Muerto, Archivos Obsoletos y Redundancias

Tras auditar línea por línea el repositorio actual (`v1.4.0`), se identificaron los siguientes elementos obsoletos y duplicados que inflan el código, dificultan el mantenimiento o ensucian el empaquetado.

### 1.1 Subsistema Legacy `pywebview` (100% Código Muerto)
Antes de migrar a Electron, el proyecto abría una ventana con `pywebview`. Hoy Electron lanza exclusivamente `backend_entry.py`, por lo que todo el subsistema `pywebview` jamás se ejecuta:
- **Dependencia innecesaria en `pyproject.toml` (línea 20):** `"pywebview>=6.2.1"` (arrastra `bottle`, `proxy_tools`, `pythonnet` y `clr_loader` en `uv.lock`).
- **Código muerto en `src/icanscan/main.py` (líneas 970–1104):** Clase completa `DesktopApi` (`save_file_dialog`, `save_pdf_dialog`, `open_pdf_dialog`, `open_image_dialog`), `start_server()` y `main()` con `webview.create_window(...)` (~135 líneas muertas).
- **Stub sin uso en `src/icanscan/__init__.py`:** `def main(): print("Hello from icanscan!")` y entrada `[project.scripts]` en `pyproject.toml`.
- **Ramas muertas `window.pywebview` en Frontend (4 componentes):** Condicionales obsoletos en `App.jsx`, `PdfCompressorView.jsx`, `PdfToolsView.jsx` y `DocumentDiffView.jsx`.

### 1.2 Recursos Estáticos Huérfanos (Plantilla Inicial de Vite y Duplicados)
- **Assets de plantilla Vite con 0 referencias en el código (a eliminar):**
  - `frontend/src/assets/hero.png` (13 KB)
  - `frontend/src/assets/react.svg` (4.1 KB)
  - `frontend/src/assets/vite.svg` (8.7 KB)
  - `frontend/public/icons.svg` (5 KB) y `frontend/public/favicon.svg` (9.5 KB — se copian innecesariamente en cada build a `frontend/dist/`).
- **Fuente TTF duplicada sin uso en runtime:**
  - `assets/icons/Kalam-Bold.ttf` (460 KB) — la app ya carga exclusivamente las fuentes `.woff2` locales desde `frontend/public/fonts/`.
- **Iconos maestros duplicados:**
  - `assets/icons/icon.ico` y `assets/icons/icon.png` son copias byte a byte idénticas de `frontend/electron/icon.ico` y `frontend/electron/icon.png`. Se unificará `frontend/electron/icon.*` como única fuente de verdad (actualizando la ruta en `scripts/Crear_Acceso_Directo_En_Escritorio.bat`).

### 1.3 Reglas CSS y Variables Muertas
- **`frontend/src/index.css`:**
  - `.tack-decoration { display: none !important; }` (líneas 180–182) junto con 7 nodos `<div className="tack-decoration" />` en `PdfToolsView.jsx` que no renderizan nada.
  - `.export-bar` y `.export-bar-divider` (líneas 690–723): estilos residuales del componente ya eliminado `ExportBar.jsx`.
  - `.page-grid-area` (líneas 872–874): selector inexistente en JSX.
- **`frontend/src/components/PreviewStudioModal.jsx` (línea 243):** Variable calculada `const cssTransform = ...` nunca utilizada.

### 1.4 Redundancias Estructurales a Consolidar
1. **`get_app_data_dir()` duplicada 4 veces en Backend** (`main.py`, `pdf_compressor.py`, `pdf_tools.py`, `diff_engine.py`, más `_log_dir()` en `backend_entry.py`):
   - **Acción:** Crear `src/icanscan/paths.py` como único punto centralizado para `APP_DATA_DIR`, `SCANS_CACHE_DIR`, `TOOLS_CACHE_DIR`, `COMPRESS_CACHE_DIR`, `DIFF_CACHE_DIR` y `LOGS_DIR`.
2. **`API_BASE` duplicada 6 veces en Frontend** (`App.jsx`, `SortablePageCard.jsx`, `PreviewStudioModal.jsx`, `PdfCompressorView.jsx`, `PdfToolsView.jsx`, `DocumentDiffView.jsx`, además con fallback al puerto viejo `8000` en vez de `18472`):
   - **Acción:** Centralizar en `frontend/src/utils/api.js`.
3. **Lógica repetida de Guardado / Apertura / Descarga en 4 vistas:**
   - Las 4 pestañas reimplementan manualmente el flujo `electronAPI.saveFileDialog` → `/api/tools/save-to-path` → `showSaveFilePicker` → descarga Blob `<a>`.
   - **Acción:** Extraer `frontend/src/utils/fileActions.js` (`pickFiles`, `saveRemoteFile`, `extractDroppedPaths`), reduciendo ~180 líneas duplicadas en los componentes React.

---

## 2. Optimizaciones de Rendimiento y Calidad de Código

1. **`LanguageContext.jsx` — Re-renders globales innecesarios:**
   - Actualmente `value={{ lang, setLang, toggleLang, t }}` crea un objeto y función `t` nuevos en cada render, y compila `new RegExp(...)` dentro de un bucle por cada reemplazo.
   - **Optimización:** Memoizar `t` y el `value` del contexto con `useCallback` / `useMemo` y usar `replaceAll(\`{${key}}\`, ...)` sin expresiones regulares dinámicas.
2. **Descomposición modular de `PdfToolsView.jsx` (actualmente 2,090 líneas en un solo archivo) y `DocumentDiffView.jsx`:**
   - Separar subcomponentes pesados (`PageLightboxModal`, tarjetas `Sortable*`, vistas específicas) y memoizarlos con `React.memo` para evitar reconciliaciones completas del árbol al escribir en un input (ej. al teclear un nombre de archivo o rango `1-3, 5`).
3. **Eliminación de lecturas dobles en `/api/diff/export` (`main.py` líneas 975–1000):**
   - Actualmente, al exportar un reporte Diff (PDF/HTML/MD/Patch), el endpoint **vuelve a ejecutar desde cero toda la comparación `compare_documents(...)`** leyendo y parseando otra vez los archivos Word/PDF.
   - **Optimización:** Cachear en memoria LRU (por hash de parámetros, máx. 8 sesiones) el último `diff_result` en `diff_engine.py`, haciendo que exportar cualquier reporte sea **instantáneo (< 50 ms)**.
4. **Seguridad y limpieza en `save_tool_output_to_path` (`main.py`):**
   - Soportar explícitamente rutas `/cache/diff/...` y streaming por bloques (`shutil.copyfileobj` con buffer de 1 MB) para archivos de 150+ MB sin picos de memoria.

---

## 3. Rediseño del Motor de Compresión PDF (`Lossless`, Re-compresión y `Target MB`)

### 3.1 Diagnóstico Técnico: ¿Por qué `Lossless Only` no redujo nada en el PDF de 150 MB?
En un PDF pesado de 150 MB (manuales ilustrados, presentaciones exportadas o libros escaneados), **entre el 95% y el 99% del peso son flujos de imagen JPEG (`/DCTDecode`) ya comprimidos**.
- `Lossless Only` ejecutaba `subset_fonts()` + `garbage=4, deflate=True, deflate_images=True`.
- `deflate_images=True` de PyMuPDF solo comprime mapas de bits crudos sin comprimir (`/FlateDecode` / BMP). Sobre imágenes JPEG ya codificadas por entropía Huffman, `zlib` obtiene **0% de reducción**.
- **Bug adicional detectado:** En `pdf_compressor.py`, si `Lossless Only` (o cualquier modo) generaba un archivo ligeramente *más pesado* o igual al original (por overhead de tabla XRef), ¡de todos modos guardaba ese resultado sin advertir al usuario!

#### ¿Sirve `Lossless Only` para algo o debemos cambiarlo?
**Sí sirve, pero solo en documentos con «grasa estructural»** (PDFs salidos de Word/AutoCAD/InDesign con fuentes completas incrustadas repetidas, metadatos XMP/EXIF/perfiles de color ICC gigantes, objetos huérfanos tras ediciones o imágenes PNG/BMP sin comprimir).
- **Mejora técnica a `Lossless`:**
  1. Añadir `doc.scrub(...)` opcional seguro (eliminar miniaturas incrustadas de página, metadatos XMP pesados y datos privados de edición sin tocar enlaces ni texto) + optimización de tablas Huffman JPEG sin pérdida de píxeles (`pikepdf` ya está presente en el entorno virtual como dependencia de `img2pdf`, por lo que `stream_decode_level` / limpieza de diccionarios no añade 0 MB al instalador).
  2. **Clamping estricto:** Si `comp_bytes >= original_bytes * 0.995`, conservar el original intacto y mostrar un diagnóstico honesto en la tarjeta: *"Este PDF ya está estructuralmente optimizado (98% de su peso son imágenes JPEG). Usa **Peso Objetivo (MB)** o **Equilibrado** para reducirlo."*

---

### 3.2 Diagnóstico: ¿Qué pasó al pulsar "Comprimir" por segunda vez? ¿Vale la pena la "Doble Compresión"?
- **Por qué no redujo más de 117 MB:** En `pdf_compressor.py` (línea 229), `compress_pdf` toma siempre `info["original_path"]` con los mismos parámetros fijos (`2200 px`, `Q82`). Por eso pulsar el botón 2 veces produjo exactamente los mismos **117 MB**.
- **¿Conviene comprimir el PDF ya comprimido (JPEG sobre JPEG)?**
  - **No directamente sobre el archivo comprimido**, porque recodificar un JPEG `Q82` encima de otro JPEG `Q82` provoca *pérdida generacional* (artefactos de bloques alrededor de las letras) ahorrando apenas 2%–4%.
  - **SÍ vale muchísimo la pena ofrecer la acción «Reducir un paso más (-15% adicional)»**, pero implementada de forma **inteligente desde el archivo original**:
    - Guardamos en `info["compression_step"]` el nivel aplicado (`Paso 1: 2200px/Q82` → `117 MB`).
    - Si el usuario ve `117 MB` y quiere bajarlo un poco más sin saltar al modo Extremo, aparece un botón rápido **`[↘ Reducir un poco más]`** en esa tarjeta que vuelve a procesar desde `original_path` bajando **un solo escalón controlado** (`Paso 2: 1950px/Q76` → `~92 MB`, `Paso 3: 1750px/Q70` → `~74 MB`), logrando **cero pérdida generacional** y control gradual.

---

### 3.3 Nueva Modalidad Estrella: **Compresión por Peso Objetivo (`Target MB`)**

Diseñada específicamente para el caso real: *"Tengo un archivo de 150 MB y necesito que pese menos de 100 MB conservando la máxima calidad posible"*.

#### A. Fundamento en Literatura y Estado del Arte (y Nuestro Impulso)
Las herramientas actuales y la literatura científica abordan este problema desde tres ángulos, cada uno con ventajas y limitaciones claras:

1. **Herramientas Open-Source de PDF (`Stirling-PDF` / `Ghostscript` / `pdfsizeopt`):**
   - `Ghostscript` y `pdfsizeopt` no poseen control de tasa (*rate-control*) por tamaño objetivo; operan con perfiles fijos (`/screen` 72 DPI, `/ebook` 150 DPI, `/printer` 300 DPI).
   - `Stirling-PDF` (`OptimizePdfController`) sí ofrece un campo *Target File Size*, pero al envolver presets discretos de Ghostscript sufre un problema ampliamente reportado: cuando el objetivo cae entre dos niveles (ej. `150 MB → 98 MB`), suele colapsar al preset más agresivo (destruyendo calidad de más) o re-procesar el PDF entero múltiples veces en disco.
2. **Transcodificación Predictiva Conjunta Escala-Calidad (Coulombe & Pigeon, IEEE ICIP / Trans. Multimedia; de Queiroz & Eschbach):**
   - Demuestran que en JPEG **nunca debe optimizarse calidad ($Q$) separado de resolución espacial ($s$)**.
   - *Trampa A:* `300 DPI + Q25` genera halos y bloques alrededor de cada letra.
   - *Trampa B:* `90 DPI + Q95` elimina el ruido de bloques, pero pixela los caracteres pequeños.
   - La máxima legibilidad (SSIM / precisión OCR) para cualquier presupuesto de bits vive sobre una **frontera conjunta $(\text{DPI}, Q)$**, donde el tamaño comprimido sigue una **Ley de Potencias respecto al paso de cuantización lineal $S(Q)$ de `libjpeg` (IJG)**:
     $$S(Q) = \begin{cases} 5000 / Q & Q < 50 \\ 200 - 2Q & Q \ge 50 \end{cases}, \qquad R(s, Q) \approx c \cdot s^2 \cdot S(Q)^{-\alpha} \quad (\alpha \approx 0.70\text{–}0.80)$$
3. **Literatura de Legibilidad Documental por Bits-Por-Píxel ($\text{bpp}$) y DPI Efectivo:**
   - En documentos con texto e ilustraciones, la legibilidad depende del **DPI efectivo impreso en la página** (obtenido en PyMuPDF con `page.get_image_rects(xref)`) y de la densidad $\text{bpp} = \frac{8 \cdot \text{Bytes}}{W \times H}$:
     - **Zona Archivo:** `250–300 DPI`, `Q85–92` ($\approx 0.70\text{–}1.40\text{ bpp}$)
     - **Punto Dulce de Lectura:** `150–200 DPI`, `Q75–84` ($\approx 0.25\text{–}0.45\text{ bpp}$)
     - **Piso Mínimo Legible:** `115 DPI`, `Q58` ($\approx 0.14\text{ bpp}$ en gris / `0.20 bpp` en color; por debajo de `100–110 DPI` o `Q50`, tipografía de 9–10 pt pierde legibilidad).

> **Nuestro impulso sobre Stirling-PDF y los modelos teóricos:**  
> Combinamos **(1) cálculo de DPI efectivo real en página con PyMuPDF**, **(2) frontera conjunta $(\text{DPI}(\theta), Q(\theta))$ parametrizada por un único índice de fidelidad $\theta \in [0, 1]$**, **(3) Muestreo Piloto Estratificado en RAM con búsqueda Secante (< 0.5 s)** para calibrar la constante $c$ real del documento sin escribir todo el PDF varias veces, y **(4) Controlador de Presupuesto en Vivo (PI)** durante la única pasada completa.

---

#### B. Piso Mínimo Legible Basado en Área Física y $\text{bpp}$ (No un % Arbitrario)
Un porcentaje fijo del peso original falla porque un PDF de 150 MB a `600 DPI` sin comprimir puede bajar a `10 MB` viéndose perfecto, mientras que un PDF de 150 MB cuyas imágenes *ya* están a `120 DPI / Q60` apenas puede bajar a `~125 MB` sin volverse ilegible.

Al cargar el archivo (`< 150 ms`), inspeccionamos sin decodificar píxeles las dimensiones $(W_i, H_i)$ y el rectángulo físico en puntos $(w_{\text{pt}}, h_{\text{pt}})$ de cada imagen $i$:
1. Calculamos las dimensiones de cada imagen limitada al **piso espacial legible (`115 DPI`)**, sin agrandar nunca imágenes que ya tengan menor resolución:
   $$W_{i,\min} = \min\left(W_i,\; \frac{w_{i,\text{pt}}}{72} \times 115\right), \qquad H_{i,\min} = \min\left(H_i,\; \frac{h_{i,\text{pt}}}{72} \times 115\right)$$
2. Estimamos el piso de bytes de imagen usando densidad mínima legible ($\text{bpp}_{\text{floor}} = 0.15$ para imágenes monocromas/grises, $0.22$ para color):
   $$B_{\text{img},\min} = \sum_{i=1}^{N} \min\left(B_{i,\text{orig}},\; \frac{W_{i,\min} \cdot H_{i,\min} \cdot \text{bpp}_{\text{floor}}}{8}\right)$$
3. Sumamos el piso estructural no-imagen ($B_{\text{fijo}} = B_{\text{total}} - B_{\text{img,orig}}$, con factor deflate conservador `0.80`):
   $$MB_{\text{min}} = \max\left(0.2,\; \frac{0.80 \cdot B_{\text{fijo}} + B_{\text{img},\min}}{1024^2}\right)$$

- **Guardrails de UX contra valores descabellados:**
  - **Tope máximo:** `Original` (ej. `150.0 MB`).
  - **Tope mínimo:** $MB_{\text{min}}$. Si el usuario ingresa `0`, valores negativos o un umbral menor a $MB_{\text{min}}$, la interfaz ajusta al piso calculado y explica el porqué (*"Piso mínimo legible calculado según la resolución actual de sus imágenes: ~X.X MB"*).

---

#### C. Algoritmo: Muestreo Piloto + Búsqueda Secante sobre Frontera $(\text{DPI}, Q)$ + Control en Vivo
1. **Curva Conjunta de Fidelidad $\theta \in [0, 1]$:**
   - $\theta = 0.0$ (Piso legible): `115 DPI`, `Q58`, `subsampling=2 (4:2:0)` + `UnsharpMask`
   - $\theta = 0.5$ (Punto dulce): `185 DPI`, `Q78`, `subsampling=1 (4:2:2)` + `UnsharpMask`
   - $\theta = 1.0$ (Alta fidelidad): `300 DPI`, `Q90`, `subsampling=0 (4:4:4)`
   *(Para valores intermedios se interpolan suavemente $\text{DPI}(\theta)$ y el paso lineal $S(Q(\theta))$).*
2. **Fase 1 — Calibración Piloto en RAM (`~200–450 ms`, cero escritura a disco):**
   - Seleccionamos una **muestra estratificada de $k = \min(8, N)$ imágenes** que representen los cuartiles de mayor peso del PDF.
   - Obtenemos una semilla analítica $\theta_0$ con la Ley de Potencias IJG ($R \propto s^2 S(Q)^{-0.75}$) para alcanzar el presupuesto de imágenes $B_{\text{img,target}} = 0.965 \cdot B_{\text{target}} - B_{\text{fijo,opt}}$.
   - Evaluamos en memoria (`io.BytesIO`) la muestra piloto en $\theta_0$ y aplicamos **2 iteraciones del Método de la Secante** sobre $\theta$ hasta que la proyección $\hat{B}_{\text{total}}(\theta^*)$ quede en la banda **`[93%, 98%]` del `Target MB`** solicitado.
3. **Fase 2 — Única Pasada Completa con Controlador de Presupuesto en Vivo:**
   - Comprimimos todas las imágenes en **1 sola pasada** usando $\theta^*$.
   - Cada 10% de avance comparamos los bytes reales acumulados contra el presupuesto esperado: si el documento real viene ligeramente más denso que la muestra piloto, ajustamos $\theta$ proporcionalmente ($\Delta Q \in [-6, +4]$) en las páginas restantes para aterrizar debajo del `Target MB` sin tener que reescribir un PDF de 150 MB dos o tres veces.

#### C. Diferenciación Clara de los 4 Perfiles en UI
| Perfil | Qué hace internamente | Cuándo usarlo |
| :--- | :--- | :--- |
| **Peso Objetivo (Target MB)** *(Nuevo)* | Calcula presupuesto exacto entre resolución, calidad JPEG y limpieza estructural para quedar justo debajo del MB indicado por el usuario. | Cuando tienes un límite específico (`< 100 MB` portal gubernamental, `< 25 MB` correo, `< 10 MB` plataforma). |
| **Equilibrado Nítido** | Alta resolución (`2200 px`, `Q82`, croma `4:4:4` sin halos) + conversión gris inteligente. Permite botón **`[↘ Reducir un paso más]`**. | Reducción general cuidando al máximo planos, manuales y tipografía pequeña. |
| **Compresión Máxima Legible** | Escala a `1600 px` (`~150 DPI`) + `Q66` + refuerzo de bordes (`UnsharpMask`) para mantener texto legible con el menor peso posible. | Archivos masivos para enviar por WhatsApp o conexiones lentas. |
| **Solo Estructura (100% Sin Pérdida)** | Purga fuentes repetidas, metadatos ocultos y flujos sin comprimir **sin tocar ni un píxel** de las imágenes JPEG. | PDFs exportados de Word/CAD con exceso de fuentes o metadatos (`~2–20%` ahorro, `0%` en PDFs de puras fotos JPEG). |

---

## 4. Arquitectura Asíncrona Local: Progreso Real, Persistencia entre Pestañas y Guardián de Concurrencia

### 4.1 ¿Qué ocurrió exactamente al cambiar de pestaña mientras comprimía?
En `App.jsx` (líneas 550–554), las vistas están montadas condicionalmente:
```jsx
{activeTab === 'compressor' && <PdfCompressorView />}
```
Al cambiar de pestaña:
1. React **desmontó** `PdfCompressorView`, destruyendo el estado local `compressing = true` y perdiendo el modal de finalización.
2. En Python, el hilo de FastAPI **siguió comprimiendo el archivo de 150 MB en segundo plano a ciegas**, consumiendo CPU y disco sin que la interfaz mostrara nada.
3. Si en la otra pestaña hubieras lanzado otra tarea pesada (ej. convertir un PDF grande a Word), ambos procesos habrían competido por CPU/RAM en tu equipo.

### 4.2 Diseño del Gestor de Tareas Locales (`JobManager` + `JobContext`)

#### A. Backend: `src/icanscan/job_manager.py`
Un coordinador ligero en memoria para procesos locales pesados:
- **`HEAVY_LOCK` (Semáforo = 1):** Solo permite **1 proceso pesado activo a la vez** en la máquina del usuario. Si llega una segunda petición pesada mientras una está corriendo, devuelve `HTTP 409 Conflict` con el nombre y porcentaje de la tarea en curso.
- **Estado de Progreso Granular + Cancelación Limpia:**
  ```json
  {
    "job_id": "a91f3c02",
    "kind": "compress_pdf",
    "title": "Comprimiendo Manual_Operacion.pdf (Objetivo < 100 MB)",
    "status": "running",
    "percent": 64,
    "current": 115,
    "total": 180,
    "unit": "páginas",
    "detail": "Página 115 de 180 • Ahorro parcial: 31.4 MB",
    "can_cancel": true,
    "result": null,
    "error": null
  }
  ```
- **Endpoints:**
  - `GET /api/jobs/active` y `GET /api/jobs/{job_id}` (polling local ultraligero cada `350 ms` únicamente mientras exista un `job_id` activo; `0` tráfico en reposo).
  - `POST /api/jobs/{job_id}/cancel` (activa `job.cancel_event.set()`, que el bucle de páginas de PyMuPDF/Pillow revisa en cada iteración para abortar en `< 200 ms` y borrar archivos parciales).

#### B. Matriz de Concurrencia: ¿Qué SÍ puede hacer el usuario y qué se bloquea mientras corre una tarea pesada?

| Operación | Categoría | ¿Permitida mientras corre una tarea pesada? |
| :--- | :---: | :--- |
| Cambiar entre las 4 pestañas de la aplicación | **Ligera** | **Sí** (el estado y progreso persisten globalmente) |
| Reordenar hojas en la Mesa, seleccionar o ajustar sliders GPU de brillo/contraste | **Ligera** | **Sí** |
| Explorar un Diff ya calculado, filtrar cambios, buscar texto o comparar textos/JSON/código pequeños (`< 2 MB`) | **Ligera** | **Sí** |
| Abrir diálogos para pre-cargar archivos en otra herramienta | **Ligera** | **Sí** |
| **Comprimir PDFs** | **Pesada** | **Bloqueada** si ya hay otra tarea pesada activa |
| **Escanear hardware WIA / Importar PDF multipágina / Exportar PDF final** | **Pesada** | **Bloqueada** mientras corre otra tarea pesada |
| **Herramientas PDF pesadas** (*Extraer imágenes*, *PDF ↔ Word/Excel/PPTX*, *Dividir / Unir PDFs*, *Reordenar y Guardar*) | **Pesada** | **Bloqueada** mientras corre otra tarea pesada |
| **Diff de PDFs/Word grandes o Diff Visual PDF píxel a píxel** | **Pesada** | **Bloqueada** mientras corre otra tarea pesada |

#### C. Dónde se mostrarán Barras de Progreso Reales
1. **Compresor PDF (`PdfCompressorView`):** Barra de progreso por archivo y global (`64% — Página 115 / 180 — Cancelar`).
2. **Mesa de Escaneo (`ScannerControls` / `PageGrid`):** Barra al **Importar PDFs multipágina** (`Importando hoja 18 de 75...`), al **Rotar en lote** y al **Exportar PDF**.
3. **Herramientas PDF (`PdfToolsView`):** Barra de progreso con porcentaje y página actual en **Extraer Imágenes**, **PDF ↔ Word / Excel / PowerPoint**, **Dividir PDF** y **Unir PDFs**.
4. **Diff Studio (`DocumentDiffView`):** Barra de progreso al extraer manuales PDF/Word grandes con imágenes y al renderizar **Visual PDF (Píxeles)**.
5. **Píldora Global Flotante en el Header (`GlobalJobBanner`):** Si el usuario cambia de pestaña mientras una tarea pesada está en curso, aparece una píldora compacta en la barra superior:
   `[⚙️ Comprimiendo Manual.pdf • 64% ████▒▒] [Ir] [✕]` — y al terminar muestra el modal/notificación aunque esté en otra pestaña. Además, mantenemos montadas con `display: none` (o estado en contexto) las vistas con trabajo activo para que **nunca se pierda el contexto visual al cambiar de pestaña**.

---

## 5. Rediseño de Document & Diff: Manuales con Imágenes y Reducción de Carga Cognitiva

### 5.1 Soporte de Imágenes en Manuales (`.docx` y `.pdf`)
Actualmente, el comparador extrae únicamente texto y tablas de archivos `.docx` y `.pdf` (las imágenes solo son visibles si ambos archivos son `.pdf` usando la vista *Visual PDF*). Para manuales operativos con capturas, diagramas e ilustraciones, añadiremos **Extracción e Inserción de Imágenes en Flujo (`Vista Documento Ilustrado`)**:

1. **Extracción en orden real de lectura (`diff_engine.py`):**
   - **En Word (`.docx`):** Al recorrer `doc.element.body`, detectamos nodos gráficos (`<a:blip r:embed="...">` y `<v:imagedata>`), extraemos el binario original de `doc.part.related_parts[rId]` hacia `/cache/diff/media/{session_id}/img_{hash[:10]}.png`, obtenemos sus dimensiones y emitimos un bloque multimedia intercalado exactamente entre los párrafos y tablas donde aparece en el manual.
   - **En PDF (`.pdf`):** Usando `page.get_text("dict", sort=True)` / `page.get_images()`, extraemos las figuras embebidas ordenadas por su coordenada vertical `y0` en cada página, intercalándolas en el flujo del documento (lo que permite incluso comparar **`Manual.docx ↔ Manual.pdf`** viendo texto + tablas + imágenes en ambos lados).
2. **Presentación Visual de las Imágenes (sin trazabilidad ruidosa):**
   - Cada imagen se muestra redimensionada limpiamente dentro de la columna de su documento (con botón de lupa para abrirla a tamaño completo en el Lightbox).
   - Calculamos un hash rápido (`SHA-256` del contenido visual):
     - Si el hash existe en el otro documento → marco neutro limpio (imagen conservada).
     - Si solo existe en `A` → marco punteado rojo suave con etiqueta `Imagen eliminada en B`.
     - Si solo existe en `B` → marco verde suave con etiqueta `Imagen nueva / actualizada en B`.
   - Un switch rápido `[🖼️ Imágenes]` permite mostrarlas u ocultarlas instantáneamente si en algún momento el usuario solo quiere revisar texto puro.

---

### 5.2 Rediseño UX de `Document & Diff`: Máxima Área de Lectura y Mínima Carga Cognitiva

#### Problema actual
En `v1.4.0`, cuando ya comparaste dos archivos, siguen abiertos al mismo tiempo: el banner de título, las 2 cajas grandes de carga A y B, la barra de formato/precisión, la fila de 5 chips de exclusión, la fila de 5 medallas de estadísticas, los 4 botones de vista, el buscador, el navegador y **4 botones distintos de exportación**. Eso consume **> 540 px verticales**, dejando apenas ~380 px para leer el documento y mostrando más de 22 controles simultáneos.

#### Solución: Diseño de Revelación Progresiva en 2 Estados + Modo Enfoque (`Maximizar`)

##### Estado 1 — Pantalla Limpia de Carga (Antes de comparar)
Solo lo esencial para empezar sin abrumar: las cajas A y B, el botón principal **Comparar** y un único botón discreto `⚙️ Opciones` por si desea ajustar reglas antes.

```text
+-----------------------------------------------------------------------------------+
| Comparador de Documentos y Código                      [✨ Ejemplo] [⚙️ Opciones] |
+---------------------------------------+---+---------------------------------------+
| [A] Original                          |   | [B] Modificado                        |
|  Arrastra Word, PDF, Código o Notebook| ⇄ |  Arrastra Word, PDF, Código o Notebook|
|  [Elegir archivo]   [Pegar texto]     |   |  [Elegir archivo]   [Pegar texto]     |
+---------------------------------------+---+---------------------------------------+
|                            [ 🔍 Comparar Diferencias ]                            |
+-----------------------------------------------------------------------------------+
```

##### Estado 2 — Modo Lectura de Diff (Se activa automáticamente al obtener resultados)
1. **Colapso automático de los paneles de carga A y B en una barra compacta de 40 px** (ahorra ~220 px verticales de inmediato; al hacer clic en `[Cambiar archivos ▾]` se despliegan suavemente cuando se necesiten).
2. **Barra única de herramientas de 1 sola fila** agrupando opciones secundarias y exportaciones dentro de **menús desplegables limpios (`Filtros ▾` y `Exportar ▾`)**, reduciendo de ~22 botones sueltos a **6 controles claros**:
3. **Botón `[⛶ Maximizar]` (o tecla `F`) y Divisor Central Ajustable (`A | B`):**
   - `Maximizar` oculta temporalmente el encabezado superior para que el visor de documentos/imágenes ocupe **~90% de la altura de la pantalla**, acompañado de control de tamaño de letra/imagen (`A- / A+`) y divisor arrastrable entre el panel izquierdo y derecho.

```text
+-----------------------------------------------------------------------------------+
| 📄 Manual_v1.docx  ⇄  📄 Manual_v2.docx [Archivos ▾]   92% (+14 -5 ~3)  [⛶ Max] |
+-----------------------------------------------------------------------------------+
| [Dividido | Documento+Img | Estructura | Visual PDF]  [🔍 Buscar] [▲ 2/9 ▼] [⚙️▾] [📥▾]
+-----------------------------------------+-----------------------------------------+
| #  | A: Manual_v1.docx                  | #  | B: Manual_v2.docx                  |
|----+------------------------------------+----+------------------------------------|
| 12 | 3.1 Instalación del sensor óptico  | 12 | 3.1 Instalación del sensor láser   |
|    |                                    |    |                                    |
|    | +----------------------------+     |    | +----------------------------+     |
|    | |   [🖼️ Diagrama_Sensor_v1]  | 🔍  |    | |   [🖼️ Diagrama_Sensor_v2]  | 🔍  |
|    | +----------------------------+     |    | |   (Imagen actualizada)     |     |
|    |                                    |    | +----------------------------+     |
| 13 | Conectar al puerto USB 2.0 trasero | 13 | Conectar al puerto USB-C lateral   |
| ····················· Mostrar 24 líneas idénticas ocultas ······················· |
+-----------------------------------------+-----------------------------------------+
```

- **Contenido del Popover `[⚙️ Filtros ▾]`** *(con contador de filtros activos, ej. `⚙️ Filtros (2)`)*:
  - `[✓] Mostrar imágenes del documento`
  - `[ ] Mostrar solo cambios`
  - `[✓] Mostrar índice lateral de cambios`
  - Separador → *Precisión:* `Palabra` / `Carácter`
  - Separador → *Ignorar:* `Espacios`, `Mayúsculas`, `Líneas vacías`, `Orden de claves JSON/XML`
- **Contenido del Menú `[📥 Exportar ▾]`** *(reemplaza los 4 botones sueltos)*:
  - `📄 Reporte PDF Redline`
  - `🌐 Reporte HTML Interactivo`
  - `📝 Resumen Markdown (.md)`
  - `🔧 Archivo Unified Diff (.patch)`

---

## 6. Plan de Ejecución por Fases (Registro de Avance)

- [x] **Fase 1 — Limpieza Profunda y Consolidación Base** *(Completada)*
  - Eliminar `pywebview` (`pyproject.toml`, `DesktopApi` en `main.py`, checks en JSX), assets huérfanos de Vite (`hero.png`, `react.svg`, `vite.svg`, `icons.svg`, `favicon.svg`, `Kalam-Bold.ttf`, iconos duplicados) y CSS muerto.
  - Crear `src/icanscan/paths.py`, `frontend/src/utils/api.js` y `frontend/src/utils/fileActions.js`; optimizar `LanguageContext.jsx` y caché LRU de exportación Diff.
- [x] **Fase 2 — Gestor Asíncrono Local (`job_manager.py` + `JobContext`) y Barras de Progreso** *(Completada)*
  - Implementar semáforo local de tareas pesadas (`HEAVY_LOCK = 1`), soporte de cancelación, persistencia de estado al cambiar de pestaña, píldora global en el header y barras de progreso en Compresor, Mesa (Importar/Exportar) y Herramientas PDF.
- [x] **Fase 3 — Motor de Compresión PDF v2 (`Target MB`, `Lossless` honesto y Paso Incremental)** *(Completada)*
  - Implementar cálculo físico de piso mínimo legible ($MB_{\text{min}}$ por área en página y $\text{bpp}$), modo **Peso Objetivo (Target MB)** con muestreo piloto en RAM + método de la Secante + control en vivo, botón **`[↘ Reducir un paso más]`** desde el original sin pérdida generacional, y clamping estricto en `Lossless`.
- [x] **Fase 4 — Diff Studio v2 (Manuales con Imágenes + UI de Baja Carga Cognitiva)** *(Completada)*
  - Extraer imágenes intercaladas en `.docx` y `.pdf`, añadir vista **Documento + Imágenes** con zoom Lightbox, colapso automático de paneles de carga, menús agrupados `Filtros ▾` / `Exportar ▾`, divisor redimensionable y modo **Maximizar (`90% vh`)**.
- [x] **Fase 5 — Pruebas Integrales, Verificación Local y Preparación `v1.5.0`** *(Completada)*
  - Pruebas unitarias e integración E2E aprobadas (`job_manager`, `Target MB` con Secante, `Diff Studio` con imágenes `DOCX ↔ PDF` y caché LRU), auditoría i18n (`383 ES == 383 EN`), `oxlint` (`0` errores), `uv.lock` depurado (-14 paquetes huérfanos de `pywebview`) y bundle de producción `frontend/dist` compilado para `v1.5.0`.
- [x] **Fase 6 — Optimización Algorítmica Big-O, Hub de Sesión Compartido y Blindaje Anti-Crash (`Marugoto Stress Test`)** *(Completada)*
  - **Hub de Documentos Compartido (`doc_cache.py` + `WorkspaceFilesContext` + `RecentFilesBar`)**: Caché $O(1)$ por huella `(abspath, size, mtime_ns)` entre las 4 pestañas, barra de reutilización en 1 clic (`→ A` / `→ B` en Diff) sin volver a subir ni re-analizar archivos.
  - **Inspección PDF $O(P + U)$ sin decodificación de píxeles**: Eliminación de `page.get_image_rects(xref)` (que disparaba `fz_run_page` sobre streams JPEG-2000 `/JPXDecode`), bajando el registro de `marugoto b1-1.pdf` (`141.3 MB`, 273 págs) + `Marugoto B1 2.pdf` (`45.5 MB`, 288 págs) de **`~81,000 ms` a `44.6 ms` (`1,816×` más rápido)**, con barra de progreso de carga y `Target MB` individual por archivo al hacer clic en cada tarjeta o botón `[Aplicar a todos]`.
  - **Compresión Multinúcleo + Decodificación Wavelet (`im.reduce` / `im.draft`)**: Lotes paralelos de 16 imágenes en `ThreadPoolExecutor` liberando el GIL en Pillow/OpenJPEG/libjpeg-turbo.
  - **Herramientas PDF $O(P)$ Instantáneas + Miniaturas Bajo Demanda**: Esqueleto de 273 páginas en **`1.55 ms`** (antes `68,094 ms`), miniaturas `/api/workspace/page-thumb/{token}/{page_num}` con pirámide wavelet JPEG-2000 `reduce=3` (`~67 ms/pág`), `Set`/`Map` $O(1)$ en lugar de `.includes()`/`.find()` $O(P^2)$ y virtualización de cuadrícula.
  - **Diff Studio $O((N+M)\log(N+M))$ + Virtualización DOM $O(1)$ + Anti-Crash**: Extracción paralela de `A` y `B`, `autojunk` adaptativo en `SequenceMatcher` (**`48.6 s → 31.6 ms`**), imágenes PDF XRef perezosas bajo demanda (`> 25` págs), comparación asíncrona `/api/diff/compare-job` con `<ProgressBarCard />` (**`73.8 s → 3.13 s`**, re-comparación en **`135 ms`**), ventana virtualizada de máximo `900` filas `<tr>` montadas en DOM, desmontaje de cuadrículas pesadas en pestañas inactivas (`isActiveTab`), `ErrorBoundary` en React y recuperación `render-process-gone` en Electron.
- [x] **Fase 7 — Pulido UX/UI de Papelería, Bandeja Hover de Sesión, ETA, Cancelación Universal y Envío Híbrido Drive/Correo** *(Completada)*
  - **Escáner (`Optical Params` estático al rotar)**: Eliminación del desplazamiento vertical causado por el banner condicional de cambios sin guardar (movido a la cabecera fija) y conservación del layout lateral hasta `760px`.
  - **Compresión Drive segura**: `Download Reduced PDF` y la barra `.ZIP` aparecen exclusivamente cuando el archivo ya fue comprimido (`compressed_path` válido), con bloqueo `400` en backend ante intentos sobre archivos sin comprimir.
  - **Retorno directo a sub-herramienta PDF + Cancelación Universal + ETA**: Registro de `sub_tab` en `JobRecord` para que `Ver` en la píldora minimizada regrese directo a la herramienta exacta (`convert_word`, `split_pdf`, etc.), `can_cancel=True` en el 100% de los procesos (incluyendo `pdf2docx` página por página) y cálculo de tiempo restante suavizado (`eta_sec` con EMA).
  - **Bandeja Hover `"En mi sesión"` (`SessionFilesDrawer.jsx`) + Caché Normalizada por Hardware**: Presupuesto LRU triple detectando RAM real vía Win32 (`8 GB → 12 archivos / 64 MB RAM / 150 MB disco`, `16 GB → 20 archivos / 128 MB RAM / 300 MB disco`, `32 GB+ → 30 archivos / 256 MB RAM / 500 MB disco`), selección múltiple y *Drag & Drop* hacia las 4 pestañas (incluyendo soltar 2 archivos a la vez en A y B de Diff Studio o directo sobre tarjetas del catálogo de PDF Tools).
  - **Google Drive & Correo sin credenciales (`share_helper.py` + `ShareOutputMenu.jsx`)**: Auto-detección de Google Drive Desktop local + subida a Google Drive Web, y envío por Outlook/MAPI con adjunto automático o Gmail Web / Outlook Web copiando el archivo real en formato Win32 `CF_HDROP` para pegar con `Ctrl+V`.
  - **Geometría UI Funky sin recortes**: Radios orgánicos asimétricos calibrados (`11px–25px` en lugar de elipses extremas de `255px–355px`), holgura interna para sombras sólidas en sidebars y marco `.paper-table-frame` sin recorte de encabezados ni números de línea.
  - **Capas Globales (`createPortal` + `z-index` aislado) & Visual PDF por Scroll + Paquete `v1.5.0` MS Store**: Renderizado mediante React Portals en `document.body` (`zIndex: 2400–2500`) para `SessionFilesDrawer`, `SketchSelect` y `ShareOutputMenu` con `.studio-layout { isolation: isolate; z-index: 1 }` para evitar cualquier superposición entre pestañas; vista **Visual PDF** continua por *scroll* vertical con filtro de páginas modificadas y salto al siguiente cambio; paquete `iCanScan Studio 1.5.0.msix` generado y notas de versión bilingües registradas en `release_notes/ms_store_release_notes.txt`.
