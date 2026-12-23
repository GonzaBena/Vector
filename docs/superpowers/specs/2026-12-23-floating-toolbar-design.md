# Barra flotante de acciones — diseño

Estado: aprobado por el usuario el 2026-12-23. Maqueta: <https://claude.ai/artifact/URohambaSaxvTmp5DsE14z>.

## Por qué

Las acciones de uso común están lejos del objeto. Para calcar una imagen hay que ir al menú Imagen,
buscar "Calco de imagen…" y elegirlo. Con la barra: tocar la imagen, tocar "Calcar…", y listo.

## Objetivos

- Una barra compacta sobre el lienzo, debajo de lo seleccionado, con acciones según el tipo de objeto.
- Resolver lo más usado en uno o dos clics, sin ir a los menús ni al panel.
- Que se pueda mover y fijar en un lugar.

**No objetivos:** reemplazar el panel de Propiedades o la barra de arriba (X, Y, An, Al, Rot siguen
ahí); que el usuario elija qué botones aparecen; formato distinto para una parte de un texto; calcar
sin diálogo.

**Anti-objetivos:** tapar lo que se está editando; quedar encima de un diálogo o un menú; que una misma
acción dé resultados distintos en la barra y en el panel.

## Enfoques

1. **Barra propia que comparte la lógica con el panel (elegido).** Acciones a un clic y un solo
   comportamiento. Obliga a separar parte de la lógica de Texto, Relleno y Trazo.
2. **Botones que abren las secciones actuales del panel en un globo.** Más rápido de construir, pero
   suma clics y tapa más diseño.
3. **Ampliar la barra de arriba.** Lo más simple, pero sigue lejos del objeto.

## Qué muestra

| Selección | Contenido, en orden |
|---|---|
| Una imagen | Calcar… · Quitar fondo… · Reemplazar… · ⋯ |
| Uno o más textos | Fuente · tamaño (− valor +) · N · K · izquierda/centro/derecha · color · ⋯ |
| Una forma, línea o trazado | Relleno · Trazo · grosor (− valor +) · A trayecto · ⋯ |
| Un grupo | Desagrupar · Entrar · ⋯ |
| Una máscara de recorte | Soltar máscara · Entrar · ⋯ |
| Varios objetos | Agrupar · Alinear ▾ · Unir ▾ · Recorte · ⋯ |
| Una referencia (PDF) | ⋯ |

- Varios objetos usan siempre la barra "Varios objetos", aunque sean todas formas, porque ahí lo
  frecuente es combinarlas. La excepción es una selección solo de textos: usa la de texto, y Agrupar y
  Alinear ▸ se suman a ⋯.
- Una línea no tiene relleno: ese botón no aparece.
- **⋯** abre el mismo tipo de menú que el clic derecho: Duplicar, Ordenar ▸, Efectos ▸, Bloquear, Eliminar.
- **Calcar…, Quitar fondo… y Reemplazar…** abren los diálogos actuales, sin cambios.
- **Unir ▾** ofrece las operaciones actuales de Buscatrazos y se deshabilita si no se pueden combinar.
- **N y K** son Negrita y Cursiva. Se deshabilitan, con una explicación al pasar el mouse, si la fuente
  no tiene esa variante. N alterna entre la variante de peso más cercana a 700 y la más cercana a 400;
  se ve activa desde 600.
- **Relleno, Trazo y color** muestran el color actual y abren el selector de color existente. Con un
  degradado, la muestra lo dibuja, y elegir un color lo reemplaza por uno sólido, igual que hoy.
- Una propiedad enlazada a una variable se ve deshabilitada, con el nombre de la variable en la ayuda.
- Con valores distintos en la selección, el control muestra "mixto". − y + cambian cada objeto desde
  su propio valor.
- Pasos: 1 pt para el tamaño y 0,25 mm para el grosor. El valor también se puede escribir.

## Dónde aparece

- Centrada debajo del recuadro de la selección, a 12 px. Si abajo no entra, pasa arriba. Si tampoco
  entra, queda dentro del lienzo, pegada al borde inferior.
- Nunca sale del área del lienzo. Si el lienzo es más angosto que la barra, los últimos botones pasan a ⋯.
- Sigue al objeto al desplazar la vista o hacer zoom, y mantiene su tamaño en pantalla.
- Si la selección queda fuera de la vista, la barra se oculta, salvo que esté fijada.

**Moverla.** Se arrastra desde los puntos de la izquierda. Al soltarla queda **fija** en ese lugar del
lienzo para cualquier selección y para la próxima vez que se abra el editor. Doble clic en los puntos la
devuelve al modo que sigue al objeto. Si la ventana se achica, se acomoda para seguir visible sin perder
la posición guardada.

**Apagarla.** Ventana › Barra flotante, activada por defecto y recordada. "Restablecer disposición"
la vuelve a activar y le quita la posición fija.

## Cuándo se oculta

- **Con cualquier diálogo abierto**, incluido el selector de color. Vuelve al cerrarlo si todavía hay
  selección. Pedido del usuario al revisar la maqueta, donde quedaba encima del diálogo.
- Durante un arrastre en el lienzo: mover, escalar, rotar, desplazar o dibujar.
- Con las herramientas Nodos, Pluma, formas, Mesa de trabajo, Mano y Zoom.
- Sin selección, o si toda la selección está oculta.

Se ve con Seleccionar, y con Texto cuando hay un texto seleccionado o en edición. Los menús y globos
siempre se dibujan encima de ella.

**Al escribir un texto:** usar un control de la barra confirma lo escrito, termina la edición y aplica el
cambio a todo el texto, que queda seleccionado. Es lo que ya hace el panel. Seguir escribiendo después de
cambiar la fuente sin volver a entrar queda fuera de este trabajo.

## Cómo se construye

- **Componente nuevo** `ui/FloatingToolbar.tsx`, montado en `canvas-stage` junto a `CanvasView`. Es
  HTML sobre el lienzo: sus clics no llegan a las herramientas.
- **Posición** en una función pura aparte (recuadro en pantalla, tamaño de la barra, tamaño del lienzo y
  posición fija → lugar), con sus propios tests. Usa `selectionBox` y `Viewport`. Al desplazar o hacer
  zoom solo cambia la posición; no se vuelve a armar el contenido.
- **Acciones**: las del `ActionRegistry` (`image.trace`, `image.removeBackground`, `object.group`,
  `object.clip`, etc.), con su mismo `enabled`. "Reemplazar imagen" hoy vive en `PropertiesPanel`: pasa a
  una acción compartida, `image.replace`. "Entrar" usa `selection.enter`, como el doble clic.
- **Lógica compartida**: se extraen de `TextSection` los cambios de fuente (familia, variante más
  cercana, carga de la fuente) y de `PropertiesPanel` los de relleno, trazo y edición con
  previsualización. El panel pasa a usar esas piezas sin cambiar cómo se ve ni cómo se comporta.
- **Diálogos**: `Dialog` usa `showModal()`, que ya se dibuja encima de la página. Además, la barra se
  oculta. `modalOpen()` hoy no avisa cuando cambia: se le agrega una suscripción. Si el selector de
  color se abre desde la barra, debe seguir montado aunque ella se oculte.
- **Arrastres**: `CanvasView` publica en `ViewState` si hay un gesto en curso, solo al empezar y al
  terminar.
- **Preferencias**: visible y posición fija se guardan con la disposición (`layout-state.ts`). Los datos
  ya guardados deben seguir cargando.
- **Accesibilidad**: `role="toolbar"` con nombre, flechas para moverse entre botones, nombre y ayuda en
  los que solo tienen ícono. Escape devuelve el foco al lienzo. Aparecer no roba el foco. Las
  animaciones respetan la preferencia de movimiento reducido.
- Se usan los colores, menús y tipografía de `theme.css`.

## Etapas

1. **Barra y acciones.** Posición, arrastre, fijado, ocultamiento, menú Ventana, ⋯ y las barras de
   imagen, grupo, máscara y varios objetos. Al terminar ya funciona "tocar imagen → Calcar…". Textos y
   formas muestran por ahora solo A trayecto (formas) y ⋯.
2. **Texto y color.** Extracción de la lógica compartida y los controles de texto, relleno y trazo.

## Cómo se comprueba

- Tests de posición: abajo, arriba, bordes, lienzo chico, fija y fuera de vista.
- Tests de contenido por tipo de selección, incluidas mixta, bloqueada, enlazada y fuente sin negrita.
- Test de regresión: con un diálogo abierto la barra no está; al cerrarlo vuelve.
- Los tests actuales del panel (`text-section`, `properties-panel`, `gradients-stroke`) pasan sin
  cambiar lo que comprueban.
- Cada cambio hecho desde la barra es un solo paso de deshacer.
- Punta a punta: seleccionar una imagen, tocar "Calcar…" y ver el diálogo sin la barra.

## Decisiones propuestas, no pedidas por el usuario

La posición fija es una sola para todos los tipos y se recuerda; Escape, pasos de − y +, 12 px de
separación; ocultarla con herramientas de dibujo; varias formas usan la barra de varios objetos; etapas.

## Libre para quien lo construya

Íconos definitivos (los de la maqueta son una guía), animación de entrada y nombres internos.
