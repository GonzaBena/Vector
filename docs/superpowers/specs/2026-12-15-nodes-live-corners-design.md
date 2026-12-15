# Nodos como en Illustrator: conversión automática y esquinas redondeables

**Fecha:** 2026-12-15 · **Tamaño:** cambio chico (sobre plan 3b, ya en `main`)

## Intención

Que la herramienta Nodos (A) se comporte como la Selección directa de Illustrator. La herramienta Seleccionar sigue editando la figura entera (mover, escalar, rotar), como hoy. Nodos edita los nodos de cualquier figura sin pasar antes por "Convertir a trayecto", y los rectángulos tienen indicadores en las esquinas para redondearlas.

## Objetivos

- **Nodos visibles sin convertir.** Con Nodos, un rectángulo muestra sus nodos al instante: los mismos que daría `toPathNode`, sin convertir todavía.
- **Conversión en el primer cambio.** Al primer cambio real sobre esos nodos, la figura se convierte sola en trayecto. Cuentan como cambio real: mover un nodo o una manija, flechas, agregar o borrar nodos, o pasar un nodo a esquina o suave. La conversión y el cambio van en una sola operación con la etiqueta del cambio (`Nodos`, `Agregar nodo`…). Un Ctrl+Z deja el rectángulo como estaba.
- **Sin cambio, sin conversión.** Mirar o seleccionar nodos no convierte nada.
- **Esquinas redondeables en rectángulos.** Cada rectángulo seleccionado muestra un indicador circular dentro de sus esquinas.
  - El indicador aparece en las esquinas seleccionadas; si no hay ninguna, en las cuatro. Una esquina cuenta como seleccionada si alguno de sus nodos lo está.
  - Arrastrar un indicador hacia el centro aumenta el radio, y hacia afuera lo achica. Todas las esquinas afectadas quedan con el mismo radio, de 0 al máximo que entra (mitad del lado menor).
  - Se ve en vivo y es una sola operación `Radio`. El rectángulo sigue siendo rectángulo: cambia su `radius` por esquina y se puede reajustar cuando quieras.

## No objetivos (por ahora)

- Indicadores de esquina en trayectos y polígonos dibujados con la pluma (opción B, para el 3c). Tampoco esquinas "vivas" en trayectos (opción C, cambiaría el formato `.vct`).
- Variables: un rectángulo con enlaces de `width`, `height` o `radius` no se convierte solo. Sigue mostrando el aviso de hoy, y su indicador de esquina no aparece si el radio está enlazado. Queda para pensar cómo hacerlo sin perder los enlaces.
- Elipses: por decisión del usuario (2026-12-15), por ahora todo esto es solo para rectángulos. Una elipse sigue mostrando el aviso de "Convertir a trayecto" y no se convierte sola. Las líneas ya editan sus nodos como hoy y no tienen indicadores.

## Anti-objetivos

- Convertir una figura sin que el usuario la haya cambiado.
- Que un cambio se deshaga en dos pasos (primero el cambio, después la conversión).
- Tocar el comportamiento de la herramienta Seleccionar.

## Enfoques considerados

- **A. Indicadores solo en rectángulos, con el radio vivo.** Es el elegido. Es lo más barato y usa el radio por esquina que ya tiene el modelo.
- **B. A más redondeo en trayectos que reconstruye la geometría.** Cada arrastre reemplaza el nodo por dos nodos y una curva, y después no se puede reajustar como radio. Queda para el 3c.
- **C. Esquinas vivas en trayectos.** Requiere un campo nuevo en el modelo y cambia el formato. Descartado por ahora.

## Decisiones mías (a revisar)

- **Sin aviso al convertir.** Illustrator avisa la primera vez. Acá Ctrl+Z la revierte de un paso y ningún enlace se pierde, porque las figuras con enlaces no se convierten.
- **Indicadores solo en Nodos.** No aparecen con Seleccionar, como describiste.
- **Ubicación del indicador.** Va dentro de la esquina, sobre la bisectriz, a una distancia de max(radio, 12 px de pantalla) desde el vértice. Así se puede agarrar aunque el radio sea 0. Respeta la rotación y la escala de la figura y de sus grupos.
- **"Convertir a trayecto" (Ctrl+Shift+O) sigue existiendo** para convertir sin editar.

## Lo que queda al que construye

- Cómo mapear los nodos "virtuales" del rectángulo a los del trayecto convertido. `toPathNode` da los mismos índices, así que una referencia `{subpath, point}` sirve antes y después.
- La tolerancia para agarrar el indicador y su dibujo. Siguen el estilo de los nodos: `#4c8dff`, círculo de unos 7 px.
