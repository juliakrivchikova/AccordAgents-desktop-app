/** This computer, as Settings → Machines shows it on top. */
export interface ThisMachineInfo {
  /** The model as its maker names it ("MacBook Pro"), or the computer's name. */
  model: string;
  /** The processor ("Apple M1 Pro"), when known. */
  chip?: string;
  memoryBytes: number;
  cores: number;
  /** The size of the disk the home folder is on. */
  diskBytes: number;
  /** Whether virtual machines can run here: a Mac with Apple silicon and
   *  virtualization (the Hosted tab shows only then). */
  canHostMachines: boolean;
}
