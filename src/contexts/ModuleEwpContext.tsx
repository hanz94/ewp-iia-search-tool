import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';

import { REVERSE_PROXY_URL } from '../components/ReverseProxyConfig';

type PartnerPhase = 'idle' | 'checking' | 'streaming' | 'ready' | 'error';
type PartnerAttempt = { controller: AbortController; stream?: EventSource };
type Partner = { partnerName: string; partnerErasmusCode: string; heiID: string };

interface ModuleEwpContextType {
  getAgreementLabel: (count: number) => string;
  formatTimeHeader: (raw: string) => string;
  formatTimeBody: (raw: string) => string;
    partnerPhase: PartnerPhase;
    progress: number;
    fetchErrorMessage: string;
    ensurePartnersLoaded: () => void;
    retryPartners: () => void;
    data: any[];
    setData: (data: any[]) => void;
    erasmusCodes: any[];
    setErasmusCodes: (codes: any[]) => void;
    institutionNames: any[];
    setInstitutionNames: (names: any[]) => void;
    partnersTimestamp: any;
    setPartnersTimestamp: (timestamp: any) => void;
    selectedErasmusCode: any;
    setSelectedErasmusCode: (code: any) => void;
    selectedInstitutionName: any;
    setSelectedInstitutionName: (name: any) => void;
    selectedHeiID: any;
    setSelectedHeiID: (id: any) => void;
    selectedHeiTimestamp: any;
    setSelectedHeiTimestamp: (timestamp: any) => void;
    dataFiltered: any[];
    setDataFiltered: (data: any[]) => void;
    dataFilteredDetails: any[];
    setDataFilteredDetails: (data: any[]) => void;
}

const ModuleEwpContext = createContext<ModuleEwpContextType | undefined>(undefined);

function getAgreementLabel(t: TFunction, count: number): string {
  const lastDigit = count % 10;
  const lastTwoDigits = count % 100;

  if (count === 1) {
    return t('EWP_AGREEMENT_SINGULAR');
  }

  if (
    lastDigit >= 2 &&
    lastDigit <= 4 &&
    !(lastTwoDigits >= 12 && lastTwoDigits <= 14)
  ) {
    return t('EWP_AGREEMENTS_PAUCAL_2_4');
  }

  return t('EWP_AGREEMENTS_PLURAL_5');
}

function formatTimeHeader(raw: string): string {
  if (!raw) return 'brak danych';

  const [, datePart, timePart] = raw.split(/,\s*|\s*-\s*/); // ["Tue", "04/02/2024", "15:09"]
  const [month, day, year] = datePart.split('/');
  const [hour, minute] = timePart.split(':');

  const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));

  const pad = (n: number) => String(n).padStart(2, '0');

  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatTimeBody(raw: string): string {
  const date = new Date(raw);

  // Add 1 hour (3600000 milliseconds) -> timezone offset +1
  const offsetDate = new Date(date.getTime() + 3600000);

  const day = String(offsetDate.getDate()).padStart(2, '0');
  const month = String(offsetDate.getMonth() + 1).padStart(2, '0'); // Months are 0-indexed
  const year = offsetDate.getFullYear();

  // Check if input contains time part (has "T" and "Z" or "T" and time)
  const hasTime = raw.includes('T');

  if (hasTime) {
    const hours = String(offsetDate.getHours()).padStart(2, '0');
    const minutes = String(offsetDate.getMinutes()).padStart(2, '0');
    return `${day}-${month}-${year} ${hours}:${minutes}`;
  } else {
    return `${day}-${month}-${year}`;
  }
}

const ModuleEwpContextProvider = ({ children }: { children: React.ReactNode }) => {

      const [partnerPhase, setPartnerPhase] = useState<PartnerPhase>('idle');
      const [progress, setProgress] = useState(0);
      const loadState = useRef<PartnerAttempt | 'idle' | 'ready' | 'error'>('idle');
      const [fetchErrorMessage, setFetchErrorMessage] = useState('');
  
      const [data, setData] = useState<Partner[]>([]);
  
      const [erasmusCodes, setErasmusCodes] = useState<string[]>([]);
      const [institutionNames, setInstitutionNames] = useState<string[]>([]);
      const [partnersTimestamp, setPartnersTimestamp] = useState<number | null>(null);
    
      const [selectedErasmusCode, setSelectedErasmusCode] = useState(null);
      const [selectedInstitutionName, setSelectedInstitutionName] = useState(null);
      const [selectedHeiID, setSelectedHeiID] = useState(null);
      const [selectedHeiTimestamp, setSelectedHeiTimestamp] = useState(null);
      const [dataFiltered, setDataFiltered] = useState([]);
      const [dataFilteredDetails, setDataFilteredDetails] = useState([]);
    

      // The provider outlives the EWP view, including switches to CSV.
      useEffect(() => () => {
        const attempt = loadState.current;
        if (typeof attempt === 'string') return;
        loadState.current = 'idle';
        attempt.controller.abort();
        attempt.stream?.close();
      }, []);

      const loadPartners = useCallback(async (from: 'idle' | 'error') => {
        if (loadState.current !== from) return;
        const attempt: PartnerAttempt = { controller: new AbortController() };
        loadState.current = attempt;
        setPartnerPhase('checking');
        setProgress(0);
        setFetchErrorMessage('');

        const finish = (error?: string) => {
          if (loadState.current !== attempt) return;
          loadState.current = error ? 'error' : 'ready';
          attempt.stream?.close();
          setFetchErrorMessage(error ?? '');
          setPartnerPhase(loadState.current);
        };

        try {
          const response = await fetch(REVERSE_PROXY_URL + '/status', { signal: attempt.controller.signal });
          if (!response.ok) return finish('initial fetch error');
          const status = await response.json();
          if (loadState.current !== attempt) return;
          if (!status?.connection) return finish('status error');
          if (!status.token) return finish('invalid token');

          const stream = new EventSource(REVERSE_PROXY_URL + '/stream/partners');
          attempt.stream = stream;
          setPartnerPhase('streaming');
          stream.onerror = () => finish('SSE connection error');
          stream.onmessage = event => {
            if (loadState.current !== attempt) return;
            try {
              const message = JSON.parse(event.data);
              if (message.error) return finish('partner stream error');
              if (message.done === true) {
                const partners: Partner[] = message.data;
                if (!Array.isArray(partners) || partners.some(p =>
                  typeof p?.partnerName !== 'string' || typeof p.partnerErasmusCode !== 'string'
                )) return finish('invalid partner data');

                setData(partners);
                setErasmusCodes(partners.map(p => p.partnerErasmusCode).filter(Boolean).sort());
                setInstitutionNames(partners.map(p => p.partnerName).filter(Boolean).sort());
                setPartnersTimestamp(Date.now());
                finish();
                return;
              }

              const value = message.progress;
              if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) {
                return finish('invalid progress');
              }
              const percent = Number(value);
              if (!Number.isFinite(percent) || percent < 0 || percent > 100) return finish('invalid progress');
              setProgress(percent);
            } catch {
              finish('invalid partner stream message');
            }
          };
        } catch {
          finish('initial fetch error');
        }
      }, []);

      const ensurePartnersLoaded = useCallback(() => {
        void loadPartners('idle');
      }, [loadPartners]);

      const retryPartners = useCallback(() => {
        void loadPartners('error');
      }, [loadPartners]);

  return (
    <ModuleEwpContext.Provider value={{ getAgreementLabel, formatTimeHeader, formatTimeBody, partnerPhase, progress, fetchErrorMessage, ensurePartnersLoaded, retryPartners, data, setData, erasmusCodes, setErasmusCodes, institutionNames, setInstitutionNames, partnersTimestamp, setPartnersTimestamp, selectedErasmusCode, setSelectedErasmusCode, selectedInstitutionName, setSelectedInstitutionName, selectedHeiID, setSelectedHeiID, selectedHeiTimestamp, setSelectedHeiTimestamp, dataFiltered, setDataFiltered, dataFilteredDetails, setDataFilteredDetails }}>
      {children}
    </ModuleEwpContext.Provider>
  );
};

const useModuleEwpContext = () => {
  const context = useContext(ModuleEwpContext);
  if (!context) {
    throw new Error('useModuleEwpContext must be used within a ModuleEwpContextProvider');
  }
  return context;
};

export { ModuleEwpContextProvider, useModuleEwpContext };
