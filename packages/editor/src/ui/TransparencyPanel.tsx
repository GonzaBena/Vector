import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { findNode, isEditable, type BlendMode, type Command, type SceneNode, type VectorDocument } from "@vector/core";
import { useDocSnapshot, useDocStore } from "../doc/store-context";
import { nodeEdits, type Edits, type PatchFor } from "../edit/node-edits";
import { execGuardedEdit } from "../edit/run-edit";
import type { Selection } from "../edit/selection";
import { BindButton, bindState, BoundChip } from "./BindButton";
import { BLEND_MODE_GROUPS, BLEND_MODE_LABELS } from "./blend-modes";
import { common } from "./ColorField";
import { Field } from "./Field";
import { percent as percentField } from "./fields";

type Props = { selection: Selection };

/**
 * Dedicated dockable Transparency section:
 * - Roomier Blend Mode selector + Opacity slider/input + variable binding for selected nodes.
 * - When no nodes are selected, lets you set the Blend Mode of the active layer.
 */
export function TransparencyPanel({ selection }: Props) {
  const store = useDocStore();
  const { document: doc } = useDocSnapshot();
  const ids = useSyncExternalStore(selection.onChange, () => selection.ids);
  const pickedLayers = useSyncExternalStore(selection.onChange, () => selection.pickedLayers);

  if (doc === null) return <div className="props transparency-panel" />;
  const nodes = ids.flatMap((id) => findNode(doc, id)?.node ?? []);

  if (nodes.length > 0) {
    const edit = nodeEdits(store, ids);
    return (
      <div className="props transparency-panel" key={ids.join(" ")}>
        <NodeBlendSelect nodes={nodes} edit={edit} />
        <OpacityRow doc={doc} nodes={nodes} edit={edit} />
      </div>
    );
  }

  const targetLayerIds = pickedLayers.length > 0 ? pickedLayers : doc.layers[0] ? [doc.layers[0].id] : [];
  const targetLayers = doc.layers.filter((l) => targetLayerIds.includes(l.id));
  if (targetLayers.length === 0) {
    return <div className="props transparency-panel" />;
  }

  const firstBlend = targetLayers[0]!.blendMode ?? "normal";
  const mixedBlend = targetLayers.some((l) => (l.blendMode ?? "normal") !== firstBlend);
  const allLocked = targetLayers.every((l) => l.locked);

  const onLayerBlend = (next: BlendMode) => {
    const patchValue = next === "normal" ? null : next;
    void execGuardedEdit(
      store,
      (d): Command[] => {
        const out: Command[] = [];
        for (const id of targetLayerIds) {
          const layer = d.layers.find((l) => l.id === id);
          if (!layer || layer.locked) continue;
          if ((layer.blendMode ?? "normal") === next) continue;
          out.push({ type: "updateLayer", id, patch: { blendMode: patchValue } });
        }
        return out;
      },
      "Modo de fusión",
    );
  };

  return (
    <div className="props transparency-panel">
      <div className="prop-group">
        <div className="prop-title">
          Modo de fusión · {targetLayers.length === 1 ? targetLayers[0]!.name : `${targetLayers.length} capas`}
        </div>
        <select
          className="vin blend-select-lg"
          aria-label="Modo de fusión"
          disabled={allLocked}
          value={mixedBlend ? "__mixed__" : firstBlend}
          onChange={(e) => {
            const val = e.currentTarget.value;
            if (val !== "__mixed__") onLayerBlend(val as BlendMode);
          }}
        >
          {mixedBlend && (
            <option value="__mixed__" disabled>
              Mixto
            </option>
          )}
          {BLEND_MODE_GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.modes.map((m) => (
                <option key={m} value={m}>
                  {BLEND_MODE_LABELS[m]}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
    </div>
  );
}

function NodeBlendSelect({ nodes, edit }: { nodes: SceneNode[]; edit: Edits }) {
  const { document: doc } = useDocSnapshot();
  const sharedBlend = common(nodes.map((n) => n.blendMode ?? "normal"));
  const disabled = doc !== null && nodes.every((n) => !isEditable(doc, n.id));

  const onBlendChange = (next: BlendMode) => {
    void edit.apply("Modo de fusión", (node) => {
      const cur = node.blendMode ?? "normal";
      if (cur === next) return null;
      return { blendMode: next === "normal" ? null : next };
    });
  };

  return (
    <div className="prop-group">
      <div className="prop-title">Modo de fusión</div>
      <select
        className="vin blend-select-lg"
        aria-label="Modo de fusión"
        disabled={disabled}
        value={sharedBlend ?? "__mixed__"}
        onChange={(e) => {
          const val = e.currentTarget.value;
          if (val !== "__mixed__") onBlendChange(val as BlendMode);
        }}
      >
        {sharedBlend === undefined && (
          <option value="__mixed__" disabled>
            Mixto
          </option>
        )}
        {BLEND_MODE_GROUPS.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.modes.map((m) => (
              <option key={m} value={m}>
                {BLEND_MODE_LABELS[m]}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

function OpacityRow({ doc, nodes, edit }: { doc: VectorDocument; nodes: SceneNode[]; edit: Edits }) {
  const bound = bindState(nodes, "opacity");
  if (bound.kind === "free") return <OpacityControls doc={doc} nodes={nodes} edit={edit} />;
  return (
    <div className="prop-group">
      <div className="prop-title">Opacidad</div>
      <div className="bindable">
        <BoundChip state={bound} what="Opacidad" />
        <BindButton doc={doc} nodes={nodes} property="opacity" what="opacidad" apply={edit.apply} />
      </div>
    </div>
  );
}

function OpacityControls({ doc, nodes, edit }: { doc: VectorDocument; nodes: SceneNode[]; edit: Edits }) {
  const shared = common(nodes.map((n) => n.opacity));
  /** The slider's value while it is dragged (percent). */
  const [drag, setDrag] = useState<number | null>(null);
  const slider = useRef<HTMLInputElement>(null);
  const set = (percent: number): PatchFor => (node) =>
    Math.abs(node.opacity - percent / 100) < 1e-9 ? null : { opacity: percent / 100 };

  // Released (pointer up, or a key step): one exec. React's onChange fires on every move.
  const release = useRef<() => void>(() => {});
  release.current = () => {
    const percent = Number(slider.current!.value);
    void edit.apply("Opacidad", set(percent)).then(() => setDrag(null));
  };
  useEffect(() => {
    const el = slider.current!;
    const fn = () => release.current();
    el.addEventListener("change", fn);
    return () => el.removeEventListener("change", fn);
  }, []);

  const percent = drag ?? Math.round((shared ?? nodes[0]!.opacity) * 100);
  return (
    <div className="prop-group">
      <div className="prop-title">Opacidad</div>
      <div className="opacity">
        <input
          ref={slider}
          type="range"
          min={0}
          max={100}
          aria-label="Deslizador de opacidad"
          value={percent}
          onChange={(e) => {
            const v = Number(e.target.value);
            setDrag(v);
            edit.preview(set(v));
          }}
        />
        <Field
          label="Opacidad"
          number={percentField}
          style={{ width: 62, flex: "none" }}
          value={drag !== null ? percentField.format(drag) : shared === undefined ? null : percentField.format(shared * 100)}
          onCommit={(text) => {
            const n = percentField.parse(text);
            if (n === null) return false;
            void edit.apply("Opacidad", set(n));
            return true;
          }}
        />
        <BindButton doc={doc} nodes={nodes} property="opacity" what="opacidad" apply={edit.apply} />
      </div>
    </div>
  );
}
