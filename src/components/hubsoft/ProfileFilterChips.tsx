'use client';

import { ChipButton } from '@/components/ui/ChipButton';
import type { AreaFilter, BondFilter } from '@/types';

interface Props {
  area: AreaFilter;
  bond: BondFilter;
  onAreaChange: (value: AreaFilter) => void;
  onBondChange: (value: BondFilter) => void;
  counts: { all: number; infra: number; irr: number; anq: number; clt: number; ter: number };
}

/* Perfil lido do nome do técnico no Hubsoft. Área (INFRA / IRR / ANQ) e vínculo
   (CLT / TER) se combinam: "INFRA + TER" mostra só infra terceirizada. */
export function ProfileFilterChips({ area, bond, onAreaChange, onBondChange, counts }: Props) {
  const areaOptions: Array<{ value: AreaFilter; label: string; count: number }> = [
    { value: 'ALL', label: 'Todos', count: counts.all },
    { value: 'INFRA', label: 'INFRA', count: counts.infra },
    { value: 'IRR', label: 'IRR', count: counts.irr },
    { value: 'ANQ', label: 'ANQ', count: counts.anq },
  ];
  const bondOptions: Array<{ value: BondFilter; label: string; count: number }> = [
    { value: 'CLT', label: 'CLT', count: counts.clt },
    { value: 'TER', label: 'TER', count: counts.ter },
  ];

  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Filtro de perfil do técnico">
      {areaOptions.map((option) => (
        <ChipButton
          key={option.value}
          active={area === option.value && (option.value !== 'ALL' || bond === 'ALL')}
          onClick={() => {
            onAreaChange(option.value);
            if (option.value === 'ALL') onBondChange('ALL');
          }}
          className="text-xs"
        >
          {option.label} <span className="tabular opacity-70">{option.count}</span>
        </ChipButton>
      ))}
      <span aria-hidden className="mx-0.5 h-4 w-px bg-line-strong" />
      {bondOptions.map((option) => (
        <ChipButton
          key={option.value}
          active={bond === option.value}
          onClick={() => onBondChange(bond === option.value ? 'ALL' : option.value)}
          className="text-xs"
          title={`Só ${option.label} (combina com a área escolhida). Clique de novo para tirar.`}
        >
          {option.label} <span className="tabular opacity-70">{option.count}</span>
        </ChipButton>
      ))}
    </div>
  );
}
