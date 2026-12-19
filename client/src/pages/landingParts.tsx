export { Btn, Input, Select, ErrorMsg } from '../ui';
export const fmtINRx = (n: number | string) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
