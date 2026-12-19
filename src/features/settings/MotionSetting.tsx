import { RubberSegment } from "../../components/reactbits";
import { useMotionLevel, type MotionLevel } from "../../lib/motion";

const OPTIONS: { value: MotionLevel; label: string }[] = [
  { value: "full", label: "Full" },
  { value: "reduced", label: "Reduced" },
  { value: "off", label: "Off" },
];

/** Full: springs and movement. Reduced: crossfades only. Off: instant. */
export function MotionSetting() {
  const { level, setLevel } = useMotionLevel();
  return <RubberSegment label="Motion" options={OPTIONS} value={level} onChange={setLevel} />;
}
