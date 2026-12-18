/** Modal to create, rename, recolor, reorder (drag) and delete (inline confirm) subjects. */
import { useEffect, useState } from "react";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { Button, ColorDot, cx, IconButton, Input, Modal } from "../../components/ui";
import { COLOR_NAMES, type ColorName } from "../../lib/palette";
import { createSubject, deleteSubject, updateSubject, type Subject } from "./subjects";
import s from "./SubjectManager.module.css";

export interface SubjectManagerProps { open: boolean; onClose: () => void; subjects: Subject[] }

export function SubjectManager({ open, onClose, subjects }: SubjectManagerProps) {
  const [list, setList] = useState(subjects);
  useEffect(() => setList(subjects), [subjects]);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<ColorName>("blue");

  // Default the new subject's color to the first one not in use.
  useEffect(() => {
    const used = new Set(subjects.map((x) => x.color));
    setNewColor(COLOR_NAMES.find((c) => c !== "gray" && !used.has(c)) ?? "gray");
  }, [subjects]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = list.findIndex((x) => x.id === active.id);
    const to = list.findIndex((x) => x.id === over.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(list, from, to);
    setList(next);
    void (async () => {
      for (const [i, x] of next.entries()) if (x.sort_order !== i + 1) await updateSubject(x.id, { sort_order: i + 1 });
    })();
  };

  const add = async () => {
    const name = newName.trim();
    if (!name) return;
    setNewName("");
    await createSubject(name, newColor);
  };

  return (
    <Modal open={open} onClose={onClose} title="Subjects" footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={list.map((x) => x.id)} strategy={verticalListSortingStrategy}>
          <ul className={s.list}>
            {list.map((x) => <SubjectRow key={x.id} subject={x} />)}
            {list.length === 0 && <li className={s.empty}>No subjects yet.</li>}
          </ul>
        </SortableContext>
      </DndContext>

      <form className={s.add} onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className={s.addRow}>
          <Plus size={15} className={s.addIcon} />
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New subject" aria-label="New subject name" />
          <Button type="submit" disabled={!newName.trim()}>Add</Button>
        </div>
        <Swatches value={newColor} onChange={setNewColor} label="New subject color" />
      </form>
    </Modal>
  );
}

function SubjectRow({ subject }: { subject: Subject }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: subject.id });
  const [name, setName] = useState(subject.name);
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setName(subject.name), [subject.name]);

  const saveName = () => {
    const v = name.trim();
    if (!v) setName(subject.name);
    else if (v !== subject.name) void updateSubject(subject.id, { name: v });
  };

  return (
    <li ref={setNodeRef} className={cx(s.row, isDragging && s.dragging)} style={{ transform: CSS.Translate.toString(transform), transition }}>
      <div className={s.rowMain}>
        <button type="button" ref={setActivatorNodeRef} className={s.handle} aria-label={`Reorder ${subject.name}`} {...attributes} {...listeners}>
          <GripVertical size={15} />
        </button>
        <button type="button" className={s.dotBtn} aria-label={`Color: ${subject.color}`} aria-expanded={picking} onClick={() => setPicking((p) => !p)}>
          <ColorDot color={subject.color} className={s.bigDot} />
        </button>
        <input className={s.name} value={name} aria-label="Subject name"
          onChange={(e) => setName(e.target.value)} onBlur={saveName}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setName(subject.name); }
          }} />
        <IconButton label={`Delete ${subject.name}`} aria-expanded={confirming} className={s.del}
          onClick={() => setConfirming((c) => !c)}>
          <Trash2 size={14} />
        </IconButton>
      </div>
      {confirming && (
        <div className={s.confirm} role="alert">
          <span className={s.confirmText}>Delete {subject.name}? Its tasks keep going without a subject.</span>
          <Button size="sm" variant="primary" autoFocus onClick={() => void deleteSubject(subject.id)}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
        </div>
      )}
      {picking && (
        <div className={s.pickRow}>
          <Swatches value={subject.color} label={`${subject.name} color`}
            onChange={(c) => { void updateSubject(subject.id, { color: c }); setPicking(false); }} />
        </div>
      )}
    </li>
  );
}

function Swatches({ value, onChange, label }: { value: string; onChange: (c: ColorName) => void; label: string }) {
  return (
    <div className={s.swatches} role="radiogroup" aria-label={label}>
      {COLOR_NAMES.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} title={c}
          className={cx(s.swatch, value === c && s.swatchOn)} onClick={() => onChange(c)}>
          <ColorDot color={c} />
        </button>
      ))}
    </div>
  );
}
