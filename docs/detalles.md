Pendientes de interfaz. El plan que los cubre: `docs/superpowers/plans/2026-12-16-editor-ui-polish-2.md`
(la tarea de cada punto va entre paréntesis).

Todo lo de este documento está hecho (Plan 4 + Pathfinder booleano).

## Ya hecho

Pathfinder (unir, restar, intersecar, excluir), paneles colapsables y redimensionables, menú Ventana, secciones reordenables, Alinear, rueda y arrastre en
inputs, menú Imagen (tamaño del lienzo y de imagen), color y miniatura de capas, guías, escalado de texto al
escribir, y lo anterior: cursor y snap de cierre con la pluma, swatches sincronizados, `:focus-visible`,
menú contextual propio, renombrar y reordenar capas y objetos, `Alt` para zoom-out, marcador `+` del texto,
tamaño de página desde la mesa de trabajo.

## Volumen y vista isométrica

La sección **Volumen** da altura y elevación (mm) a rectángulos, elipses y trazados cerrados; las dos se pueden
vincular a una variable numérica. **Crear vista isométrica** (ahí o en el menú Objeto) dibuja al lado una vista
vinculada: se rehace cuando cambian los originales, también si los edita la IA.

- **Con la vista seleccionada:** esquina desde la que se mira, escala y sombreado. *Desvincular* la deja como está;
  *Expandir* además suelta las caras para editarlas. Mientras esté vinculada, lo que se edite a mano en sus caras se
  pierde al regenerarse.
- **Una figura dentro de otra más baja** se apoya encima; una figura sin altura queda dibujada sobre la que tiene debajo.
- Ocultar el original no lo saca de la vista; borrarlo sí. El borrador y el Constructor de formas crean objetos
  nuevos, que quedan fuera de la vista. *Restar* y *Deformar* conservan el vínculo.
- **Límites:** textos, imágenes, líneas y grupos con máscara no entran. Si dos figuras se atraviesan, cada una tapa lo
  que tiene detrás; con tres o más atravesadas en el mismo lugar puede quedar algún orden equivocado.

## Vista 3D

El botón **3D** (abajo a la derecha del lienzo), `Shift+3` o Ver > Vista 3D inclinan la hoja hasta verla en
isométrica: las figuras con altura crecen desde el piso y lo dibujado sobre ellas (texto, imágenes, líneas) sube con su
tapa. Es una forma de mirar: no cambia el documento ni agrega pasos al historial.

- Clic selecciona. Arrastrar una figura la desliza sobre el piso, sin cambiar su elevación (`Shift`: sobre un solo eje
  de la hoja; `Ctrl` o `⌘`: sin imán; `Esc`: la deja donde estaba). Arrastrar fuera de las figuras mueve la vista; también con `Espacio`
  o el botón del medio. La rueda y el zoom andan como siempre. La altura se cambia desde Volumen.
- Para girar, redimensionar o mover con números en 3D: los campos de Propiedades o de la barra superior. Se ven en vivo al arrastrar
  la letra o la unidad del campo, o al escribir; es un solo paso de deshacer y `Esc` lo descarta.
- Una figura con Elevación que no se apoya entera en otra muestra su sombra justo debajo y líneas punteadas hasta ella. Son
  ayudas de la vista: no se exportan.
- `←` y `→` giran a la esquina siguiente. `Esc` o `Shift+3` vuelven a la planta, con el encuadre de antes si no se movió
  la vista.
- Elegir una herramienta de dibujo vuelve a la planta. Con «reducir movimiento» en el sistema no hay animación.
- Los grupos de recorte, las cotas y las vistas isométricas vinculadas se ven planos, apoyados en la hoja.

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
