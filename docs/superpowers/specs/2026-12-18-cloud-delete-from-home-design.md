# Eliminar archivos de la nube desde la pantalla de inicio — diseño corto

**Por qué:** en la pantalla de inicio, Recientes tiene una "×" al pasar el mouse, pero las tarjetas de
Mi Nube y Plantillas no se pueden borrar (solo desde Archivo › Abrir, que no es obvio).

**Objetivos:** borrar proyectos y plantillas de la nube desde las tarjetas de inicio, con confirmación.
**No objetivos:** borrar fuentes de la nube; abrir el explorador de archivos.
**Anti-objetivo:** que la "×" de la nube se confunda con "Quitar de recientes" (que no borra nada) o que
borre sin avisar.

## Enfoques
1. **"×" por tarjeta en `WelcomeCloudGrid` + diálogo de confirmación, reutilizando `api.cloud.deleteItem`** (elegido).
2. Solo mejorar el descubrimiento de Eliminar en Abrir: no resuelve el pedido.
3. Abrir la carpeta de la nube en el explorador: depende de la plataforma y no aplica al servidor remoto.

## Diseño
- `WelcomeCloudGrid`: botón `welcome-card-remove` ("Eliminar de la nube") en cada tarjeta, mismo estilo/hover que Recientes.
- Nuevo diálogo `cloudDelete { item }` en `FileFlows` que confirma y llama a `deleteItem`; luego `refreshCloud()` y recarga de la lista; errores visibles.
- Archivo › Abrir › Eliminar usa el mismo diálogo de confirmación.
- Se pueden borrar también tarjetas en conflicto o sin caché; offline queda "Pendiente de borrar".
- Tests en `packages/editor/test/cloud-ui.test.tsx`.
