# Política de Privacidad / Privacy Policy — iCanScan Studio

**Última actualización / Last updated:** 20 de octubre de 2026  
**Desarrollador / Publisher:** Angel Merino (`acedeno00@gmail.com`)  
**Aplicación / Application:** iCanScan Studio (Microsoft Store / Desktop App)

---

## 🇪🇸 Español — Política de Privacidad

**Angel Merino** ("nosotros", "nuestro") se compromete a proteger la privacidad de los usuarios de **iCanScan Studio** ("la Aplicación"). Esta Política de Privacidad describe de forma transparente cómo se gestiona la información dentro de la Aplicación.

### 1. Procesamiento 100% Local y Cero Recopilación de Datos
**iCanScan Studio es una aplicación de escritorio que funciona de manera 100% local y sin conexión (*offline*) en el dispositivo del usuario.**
- **Sin recopilación de datos personales:** No recopilamos, solicitamos, almacenamos ni transmitimos nombres, correos electrónicos, direcciones IP, identificadores de dispositivo ni ningún otro dato personal.
- **Privacidad absoluta de documentos:** Todos los documentos escaneados, imágenes importadas, archivos PDF y documentos de Office (Word `.docx`, Excel `.xlsx`, PowerPoint `.pptx`) se procesan exclusivamente en la memoria y almacenamiento local de su equipo. Ningún archivo ni fragmento de documento abandona jamás su ordenador.
- **Sin telemetría ni rastreadores:** La Aplicación no incluye SDKs de analítica, telemetría oculta, cookies ni redes publicitarias. Incluso las fuentes tipográficas de la interfaz (`Kalam` y `Patrick Hand`) están empaquetadas localmente para no realizar peticiones a servidores CDN externos.

### 2. Almacenamiento Temporal Local y Limpieza Automática
Para ofrecer previsualizaciones en tiempo real, ajustes ópticos y conversiones de formato, la Aplicación utiliza un directorio de trabajo temporal exclusivamente dentro de la cuenta local del usuario (`%LOCALAPPDATA%\iCanScan\`):
- **Caché de sesión (`scans_cache` y `compress_cache`):** Almacena temporalmente las hojas escaneadas, miniaturas y archivos en proceso. Estos archivos pueden eliminarse en cualquier momento mediante el botón **"Limpiar Mesa"** dentro de la aplicación y se purgan automáticamente al iniciar la aplicación si tienen más de 24 horas de antigüedad.
- **Registros de diagnóstico local (`logs`):** Se genera un archivo de registro técnico local (`backend.log`) únicamente en su disco duro para facilitar la solución de problemas de arranque. Este registro nunca se envía por internet.

### 3. Acceso a Hardware de Escaneo (WIA) y Sistema de Archivos
- **Escáneres físicos (WIA):** La Aplicación se comunica con el servicio *Windows Image Acquisition (WIA)* únicamente cuando el usuario presiona el botón de escaneo o actualiza la lista de dispositivos conectados.
- **Sistema de archivos local (`runFullTrust`):** La Aplicación solo lee o guarda archivos en las rutas que el usuario selecciona explícitamente mediante los cuadros de diálogo nativos del sistema operativo ("Abrir" / "Guardar como") o mediante acciones directas de arrastrar y soltar (*Drag & Drop*).

### 4. Servicios de Terceros y Enlaces Externos
La Aplicación no comparte información con terceros. El único enlace externo presente en la interfaz es un botón opcional y voluntario de apoyo al desarrollador (*Buy Me a Coffee*), el cual solo se abre en el navegador predeterminado del sistema si el usuario decide hacer clic en él.

### 5. Cambios a esta Política de Privacidad
Cualquier actualización futura de esta Política de Privacidad se publicará en este documento dentro del repositorio oficial del proyecto.

### 6. Contacto
Si tiene alguna pregunta acerca de esta Política de Privacidad o sobre el funcionamiento de **iCanScan Studio**, puede contactar al desarrollador en:
- **Desarrollador:** Angel Merino
- **Correo electrónico:** `acedeno00@gmail.com`
- **Repositorio oficial:** [https://github.com/anmerino-pnd/icanScan](https://github.com/anmerino-pnd/icanScan)

---

## 🇺🇸 English — Privacy Policy

**Angel Merino** ("we", "our") is committed to protecting the privacy of users of **iCanScan Studio** ("the Application"). This Privacy Policy explains how information is handled within the Application.

### 1. 100% Local Processing & Zero Data Collection
**iCanScan Studio is a 100% offline desktop application that runs entirely on your local device.**
- **No Personal Data Collection:** We do not collect, request, store, or transmit names, email addresses, IP addresses, device identifiers, or any personally identifiable information (PII).
- **Complete Document Privacy:** All scanned pages, imported images, PDF files, and Office documents (Word `.docx`, Excel `.xlsx`, PowerPoint `.pptx`) are processed strictly on your local machine. Your files never leave your computer and are never uploaded to any cloud or external server.
- **No Telemetry or Third-Party Trackers:** The Application contains zero analytics SDKs, telemetry scripts, cookies, or advertising networks. All UI assets and fonts (`Kalam` and `Patrick Hand`) are bundled locally inside the application package so no external CDN requests are ever made.

### 2. Local Temporary Storage & Automatic Cleanup
To provide real-time previews, optical adjustments, and document conversions, the Application uses a local working directory under your user profile (`%LOCALAPPDATA%\iCanScan\`):
- **Session Cache (`scans_cache` and `compress_cache`):** Temporarily holds scanned sheets, thumbnails, and processed files during your active session. Users can purge these files immediately using the **"Clear Desk"** button in the UI, and the Application automatically deletes cached files older than 24 hours on startup.
- **Local Diagnostic Logs (`logs`):** A local startup log (`backend.log`) is written strictly to your local disk to assist with troubleshooting if needed. It is never transmitted over the network.

### 3. Scanner Hardware (WIA) & Filesystem Permissions
- **Scanner Access (WIA):** The Application communicates with *Windows Image Acquisition (WIA)* drivers strictly on-demand when you initiate a scan or refresh connected devices.
- **Local Filesystem (`runFullTrust`):** The Application only reads from or writes to file paths explicitly chosen by the user via native Windows File Dialogs ("Open" / "Save As") or direct Drag & Drop interactions.

### 4. Third-Party Services & External Links
We do not sell, rent, or share any data with third parties. The Application includes an optional, voluntary support link (*Buy Me a Coffee*) that opens in your default web browser only if you explicitly click it.

### 5. Changes to This Privacy Policy
We may update this Privacy Policy from time to time. Any updates will be published in this document within the official repository.

### 6. Contact Us
If you have any questions about this Privacy Policy or the practices of **iCanScan Studio**, please contact:
- **Developer:** Angel Merino
- **Email:** `acedeno00@gmail.com`
- **Official Repository:** [https://github.com/anmerino-pnd/icanScan](https://github.com/anmerino-pnd/icanScan)
