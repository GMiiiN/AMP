/** 숫자 8자리를 YYYY-MM-DD 형태로 표시한다. 날짜 유효성은 저장 시 검증한다. */
export function formatDateInput(value: string): string {
  const digits = value.replace(/[^0-9]/g, "").slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}
