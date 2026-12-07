import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { refChoices, type VersionSummary } from '@/lib/configuration-ref';

export function VersionPicker({
  versions,
  value,
  onChange,
  id,
  label,
  descriptive = false,
}: {
  versions: VersionSummary[];
  value: string;
  onChange: (value: string) => void;
  id: string;
  label: string;
  descriptive?: boolean;
}) {
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full min-w-0" aria-label={label}>
        <SelectValue placeholder="Choose a version" />
      </SelectTrigger>
      <SelectContent>
        {refChoices(versions, descriptive, [value]).map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
