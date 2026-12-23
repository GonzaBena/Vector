Pendientes de interfaz. El plan que los cubre: `docs/superpowers/plans/2026-12-16-editor-ui-polish-2.md`
(la tarea de cada punto va entre paréntesis).

Todo lo de este documento está hecho (Plan 4 + Pathfinder booleano).

## Ya hecho

Pathfinder (unir, restar, intersecar, excluir), paneles colapsables y redimensionables, menú Ventana, secciones reordenables, Alinear, rueda y arrastre en
inputs, menú Imagen (tamaño del lienzo y de imagen), color y miniatura de capas, guías, escalado de texto al
escribir, y lo anterior: cursor y snap de cierre con la pluma, swatches sincronizados, `:focus-visible`,
menú contextual propio, renombrar y reordenar capas y objetos, `Alt` para zoom-out, marcador `+` del texto,
tamaño de página desde la mesa de trabajo.

## Barra flotante

Al seleccionar algo aparece debajo una barra con sus acciones más usadas; el resto está en ⋯, igual que lo que
no entra cuando el lienzo es angosto.

- **Moverla:** se arrastra de los puntitos y queda fija en ese lugar, para cualquier selección y también al
  volver a abrir el editor. Doble clic en los puntitos: vuelve a seguir al objeto.
- **Apagarla:** `Ventana › Barra flotante`. `Ventana › Restablecer disposición` la vuelve a mostrar y a soltar.
- **Se esconde sola** con un diálogo abierto, mientras se arrastra algo en el lienzo y con las herramientas de
  dibujo (con Texto sigue para los textos).
- **Teclado:** con el foco en la barra, ← y → pasan de un botón a otro y `Esc` la deja. Un clic no le da el foco:
  las flechas siguen moviendo el objeto.
- Un relleno o trazo enlazado a una variable se cambia desde la variable: su botón queda deshabilitado.
