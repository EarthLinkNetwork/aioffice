import {createContext} from 'react';
export type Recognize=(raw:Uint8Array,signal:AbortSignal)=>Promise<string|undefined>;
export const Cloud=createContext<Recognize|undefined>(undefined);
