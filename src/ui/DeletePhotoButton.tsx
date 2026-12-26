import { IconTrash } from "./Icons";

export function DeletePhotoButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="del"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <IconTrash />
    </button>
  );
}
