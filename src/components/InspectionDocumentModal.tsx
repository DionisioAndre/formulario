import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  Printer,
  Share2,
  X,
  Check,
  ExternalLink,
  MapPin,
  Phone,
  Globe,
  Mail,
} from 'lucide-react';
import QRCode from 'qrcode';
import { downloadInspectionPdf, getInspectionPdfBlobUrl } from '../lib/pdfGenerator.ts';
import { AuthImage } from './AuthImage.tsx';
import {
  PHOTO_CATEGORY_LABELS,
  STATUS_LABELS,
  type InspectionRecord,
  type PaintRating,
} from '../types/vistoria.ts';

interface InspectionDocumentModalProps {
  inspection: InspectionRecord;
  onClose: () => void;
}

function PrintCheck({ checked, label }: { checked: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 mr-3 my-0.5 text-[11px] text-neutral-900">
      <span
        className={`inline-flex items-center justify-center w-3 h-3 border text-[9px] leading-none ${
          checked
            ? 'bg-[#C2471F] border-[#C2471F] text-white font-bold'
            : 'bg-white border-neutral-800 text-transparent'
        }`}
      >
        ✓
      </span>
      <span>{label}</span>
    </span>
  );
}

function PrintableDocumentSheet({
  inspection,
  qrDataUrl,
}: {
  inspection: InspectionRecord;
  qrDataUrl: string | null;
}) {
  const d = inspection.data;
  const mainTitle =
    inspection.template_title && inspection.template_title.includes('—')
      ? inspection.template_title.split('—')[0].trim().toUpperCase()
      : 'FICHA DE VISTORIA TÉCNICA';
  const subTitle =
    inspection.template_title && inspection.template_title.includes('—')
      ? `${inspection.template_title.split('—')[1].trim().toUpperCase()} | ${inspection.condominium.toUpperCase()}`
      : `TRABALHOS DE PINTURA EXTERIOR | ${inspection.condominium.toUpperCase()}`;

  const evalItems: { label: string; rating: PaintRating }[] = [
    { label: 'Pintura das fachadas', rating: d.sec3?.elements?.pintura_fachadas || '' },
    { label: 'Paredes exteriores', rating: d.sec3?.elements?.paredes_exteriores || '' },
    { label: 'Muros exteriores', rating: d.sec3?.elements?.muros_exteriores || '' },
    { label: 'Colunas e pilares', rating: d.sec3?.elements?.colunas_pilares || '' },
    { label: 'Beirais e platibandas', rating: d.sec3?.elements?.beirais_platibandas || '' },
    { label: 'Portões e grades', rating: d.sec3?.elements?.portoes_grades || '' },
  ];

  const compWorks = [
    'Lavagem das fachadas',
    'Raspagem da tinta antiga',
    'Lixagem das paredes',
    'Tratamento de fissuras',
    'Reparação do reboco',
    'Tratamento de humidade',
    'Aplicação de primário / selante',
    'Aplicação de massa',
    'Protecção de portas e janelas',
    'Protecção de pavimentos e jardins',
  ];

  const presentCats = new Set((inspection.photos ?? []).map((p) => p.category));

  const formatDatePt = (iso: string | null | undefined) => {
    if (!iso) return '____ / ____ / ______';
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return dt.toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric' });
  };

  return (
    <div className="bg-white text-neutral-950 mx-auto max-w-[210mm] p-6 sm:p-8 border border-neutral-200 print:border-0 print:p-0 text-[11px] leading-snug">
      {/* EXACT REFERENCE HEADER */}
      <header className="flex items-center justify-between gap-6 pb-3 border-b border-neutral-300">
        <div className="shrink-0">
          <img
            src="/assets/nwayami-logo.png"
            alt="N.WAYAMI — Comércio Geral e Prestação de Serviços"
            className="h-14 w-auto object-contain"
          />
        </div>
        <div className="text-right">
          <h1 className="font-display text-lg font-extrabold tracking-tight text-neutral-950 leading-tight">
            {mainTitle}
          </h1>
          <p className="font-display text-[11px] font-bold text-[#C2471F] uppercase tracking-wide mt-0.5">
            {subTitle}
          </p>
          <p className="text-[10px] text-neutral-500 font-mono mt-1">
            N.º {inspection.inspection_number} · Versão {inspection.version} · Estado: {STATUS_LABELS[inspection.status]}
          </p>
        </div>
      </header>

      {/* SECÇÃO 1 */}
      <section className="mt-4 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-2">
          1. Identificação do Imóvel
        </h2>
        <div className="grid grid-cols-12 border border-neutral-300">
          <div className="col-span-5 p-1.5 border-b border-r border-neutral-300">
            <span className="font-semibold">N.º da casa:</span> {d.sec1?.houseNumber || inspection.house_number || '—'}
          </div>
          <div className="col-span-7 p-1.5 border-b border-neutral-300">
            <span className="font-semibold">Rua / Avenida:</span> {d.sec1?.street || inspection.street || '—'}
          </div>
          <div className="col-span-5 p-1.5 border-r border-neutral-300">
            <span className="font-semibold">Data da vistoria:</span>{' '}
            {formatDatePt(d.sec1?.inspectionDate || inspection.inspection_date)}
          </div>
          <div className="col-span-7 p-1.5">
            <span className="font-semibold">Técnico responsável:</span>{' '}
            {d.sec1?.technicianName || inspection.technician_name}
          </div>
        </div>
      </section>

      {/* SECÇÃO 2 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-2">
          2. Características da Residência
        </h2>
        <div className="mb-1.5">
          <span className="font-semibold mr-2">Tipo de residência:</span>
          {['Moradia térrea', '1.º andar', '2 pisos', 'Edifício com mais de 2 pisos', 'Outro'].map((opt) => (
            <PrintCheck
              key={opt}
              checked={d.sec2?.residenceType === opt}
              label={opt === 'Outro' && d.sec2?.residenceTypeOther ? `Outro: ${d.sec2.residenceTypeOther}` : opt}
            />
          ))}
        </div>
        <div className="grid grid-cols-4 border border-neutral-300">
          <div className="p-1.5 border-r border-neutral-300">
            <span className="font-semibold">N.º de pisos:</span> {d.sec2?.floors || '—'}
          </div>
          <div className="p-1.5 border-r border-neutral-300">
            <span className="font-semibold">Altura aprox.:</span>{' '}
            {d.sec2?.approxHeightM ? `${d.sec2.approxHeightM} m` : '—'}
          </div>
          <div className="p-1.5 border-r border-neutral-300">
            <span className="font-semibold">N.º de fachadas:</span> {d.sec2?.facadesCount || '—'}
          </div>
          <div className="p-1.5">
            <span className="font-semibold">Área de pintura:</span>{' '}
            {d.sec2?.paintAreaSqm ? `${d.sec2.paintAreaSqm} m²` : '—'}
          </div>
        </div>
      </section>

      {/* SECÇÃO 3 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          3. Estado Actual da Pintura Exterior
        </h2>
        <p className="text-[10.5px] mb-1">Avaliação das condições das superfícies exteriores:</p>
        <table className="w-full border-collapse border border-neutral-300 mb-2">
          <thead>
            <tr className="bg-neutral-900 text-white text-[10.5px]">
              <th className="py-1 px-2 text-left w-1/2">Elemento a avaliar</th>
              <th className="py-1 px-2 text-center">Bom</th>
              <th className="py-1 px-2 text-center">Razoável</th>
              <th className="py-1 px-2 text-center">Mau</th>
            </tr>
          </thead>
          <tbody>
            {evalItems.map((el) => (
              <tr key={el.label} className="border-t border-neutral-300">
                <td className="py-1 px-2 border-r border-neutral-300">{el.label}</td>
                {(['Bom', 'Razoável', 'Mau'] as PaintRating[]).map((r) => (
                  <td key={r} className="py-1 px-2 text-center border-r last:border-r-0 border-neutral-300">
                    <span
                      className={`inline-flex items-center justify-center w-3 h-3 border text-[9px] ${
                        el.rating === r
                          ? 'bg-[#C2471F] border-[#C2471F] text-white font-bold'
                          : 'bg-white border-neutral-800 text-transparent'
                      }`}
                    >
                      ✓
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mb-1">
          <span className="font-semibold mr-2">Problemas identificados:</span>
          {[
            'Tinta descascada',
            'Fissuras / rachaduras',
            'Humidade',
            'Manchas de infiltração',
            'Bolor / fungos',
            'Desgaste da pintura',
            'Reboco danificado',
            'Salitre',
            'Outros',
          ].map((p) => (
            <PrintCheck
              key={p}
              checked={(d.sec3?.problems ?? []).includes(p)}
              label={p === 'Outros' && d.sec3?.problemsOther ? `Outros: ${d.sec3.problemsOther}` : p}
            />
          ))}
        </div>
        <div>
          <span className="font-semibold mr-2">Estado geral:</span>
          {['Bom', 'Pequenos reparos', 'Preparação profunda', 'Remoção da tinta antiga'].map((g) => (
            <PrintCheck key={g} checked={d.sec3?.generalState === g} label={g} />
          ))}
        </div>
      </section>

      {/* SECÇÃO 4 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          4. Condições de Acesso para Aplicação de Andaimes
        </h2>
        <div className="space-y-1">
          <div>
            <span className="font-semibold mr-2">Espaço para montagem:</span>
            {['Sim', 'Não', 'Parcialmente'].map((o) => (
              <PrintCheck key={o} checked={d.sec4?.assemblySpace === o} label={o} />
            ))}
          </div>
          <div>
            <span className="font-semibold mr-2">Acesso à residência:</span>
            {['Fácil', 'Condicionado', 'Difícil'].map((o) => (
              <PrintCheck key={o} checked={d.sec4?.residenceAccess === o} label={o} />
            ))}
          </div>
          <div>
            <span className="font-semibold mr-2">Tipo de acesso:</span>
            {['Frente', 'Lateral direita', 'Lateral esquerda', 'Traseira', 'Terreno vizinho mediante autorização'].map(
              (o) => (
                <PrintCheck key={o} checked={(d.sec4?.accessTypes ?? []).includes(o)} label={o} />
              )
            )}
          </div>
          <div>
            <span className="font-semibold mr-2">Obstáculos no local:</span>
            {['Árvores', 'Cabos eléctricos', 'Muros', 'Passeios', 'Telhados / coberturas', 'Tubagens', 'Outros'].map(
              (o) => (
                <PrintCheck
                  key={o}
                  checked={(d.sec4?.obstacles ?? []).includes(o)}
                  label={o === 'Outros' && d.sec4?.obstaclesOther ? `Outros: ${d.sec4.obstaclesOther}` : o}
                />
              )
            )}
          </div>
          <div>
            <span className="font-semibold mr-2">Necessidade de andaimes:</span>
            {['Sim', 'Não', 'Apenas em determinadas zonas'].map((o) => (
              <PrintCheck key={o} checked={d.sec4?.scaffoldNeeded === o} label={o} />
            ))}
          </div>
          <div>
            <span className="font-semibold mr-2">Equipamento necessário:</span>
            {['Andaime convencional', 'Móvel', 'Escada profissional', 'Plataforma elevatória', 'Outro'].map((o) => (
              <PrintCheck
                key={o}
                checked={(d.sec4?.equipmentNeeded ?? []).includes(o)}
                label={o === 'Outro' && d.sec4?.equipmentOther ? `Outro: ${d.sec4.equipmentOther}` : o}
              />
            ))}
          </div>
          <p>
            <span className="font-semibold">Observações sobre o acesso:</span> {d.sec4?.accessNotes || 'Sem observações.'}
          </p>
        </div>
      </section>

      {/* SECÇÃO 5 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          5. Estado de Inclinação e Condições do Solo
        </h2>
        <div className="space-y-1">
          <div>
            <span className="font-semibold mr-2">Inclinação do terreno:</span>
            {['Plano', 'Ligeiramente inclinado', 'Moderadamente inclinado', 'Muito inclinado'].map((o) => (
              <PrintCheck key={o} checked={d.sec5?.slope === o} label={o} />
            ))}
          </div>
          <div>
            <span className="font-semibold mr-2">Tipo de superfície:</span>
            {['Terra', 'Cimento', 'Betão', 'Pavimento / calçada', 'Areia', 'Outro'].map((o) => (
              <PrintCheck
                key={o}
                checked={(d.sec5?.surfaceType ?? []).includes(o)}
                label={o === 'Outro' && d.sec5?.surfaceOther ? `Outro: ${d.sec5.surfaceOther}` : o}
              />
            ))}
          </div>
          <div>
            <span className="font-semibold mr-2">Estabilidade do solo:</span>
            {['Firme e estável', 'Irregular', 'Escorregadio', 'Arenoso / solto', 'Risco de abatimento'].map((o) => (
              <PrintCheck key={o} checked={d.sec5?.stability === o} label={o} />
            ))}
          </div>
          <div className="flex flex-wrap gap-x-6">
            <div>
              <span className="font-semibold mr-1.5">Desníveis no terreno:</span>
              <PrintCheck checked={d.sec5?.terrainUneven === 'Sim'} label="Sim" />
              <PrintCheck checked={d.sec5?.terrainUneven === 'Não'} label="Não" />
            </div>
            <div>
              <span className="font-semibold mr-1.5">Acumulação de água:</span>
              <PrintCheck checked={d.sec5?.waterAccumulation === 'Sim'} label="Sim" />
              <PrintCheck checked={d.sec5?.waterAccumulation === 'Não'} label="Não" />
            </div>
            <div>
              <span className="font-semibold mr-1.5">Preparação / nivelamento:</span>
              <PrintCheck checked={d.sec5?.levelingNeeded === 'Sim'} label="Sim" />
              <PrintCheck checked={d.sec5?.levelingNeeded === 'Não'} label="Não" />
            </div>
          </div>
          <p>
            <span className="font-semibold">Observações sobre o terreno:</span>{' '}
            {d.sec5?.terrainNotes || 'Sem observações.'}
          </p>
        </div>
      </section>

      {/* SECÇÃO 6 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          6. Trabalhos Complementares Necessários
        </h2>
        <div className="grid grid-cols-2 border border-neutral-300">
          {compWorks.map((w, idx) => (
            <div
              key={w}
              className={`p-1.5 border-b border-neutral-300 ${idx % 2 === 0 ? 'border-r' : ''}`}
            >
              <PrintCheck checked={(d.sec6?.complementaryWorks ?? []).includes(w)} label={w} />
            </div>
          ))}
          <div className="col-span-2 p-1.5">
            <PrintCheck
              checked={(d.sec6?.complementaryWorks ?? []).includes('Outros')}
              label={d.sec6?.complementaryOther ? `Outros: ${d.sec6.complementaryOther}` : 'Outros'}
            />
          </div>
        </div>
      </section>

      {/* SECÇÃO 7 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          7. Condições de Segurança e Logística
        </h2>
        <div className="space-y-1">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="font-semibold mr-1.5">Armazenamento de materiais:</span>
              <PrintCheck checked={d.sec7?.storageSpace === 'Sim'} label="Sim" />
              <PrintCheck checked={d.sec7?.storageSpace === 'Não'} label="Não" />
            </div>
            <div>
              <span className="font-semibold mr-1.5">Acesso a água:</span>
              <PrintCheck checked={d.sec7?.waterAccess === 'Sim'} label="Sim" />
              <PrintCheck checked={d.sec7?.waterAccess === 'Não'} label="Não" />
            </div>
            <div>
              <span className="font-semibold mr-1.5">Energia eléctrica:</span>
              <PrintCheck checked={d.sec7?.electricAccess === 'Sim'} label="Sim" />
              <PrintCheck checked={d.sec7?.electricAccess === 'Não'} label="Não" />
            </div>
            <div>
              <span className="font-semibold mr-1.5">Estacionamento apoio:</span>
              <PrintCheck checked={d.sec7?.supportParking === 'Sim'} label="Sim" />
              <PrintCheck checked={d.sec7?.supportParking === 'Não'} label="Não" />
            </div>
          </div>
          <div>
            <span className="font-semibold mr-1.5">Riscos identificados para os trabalhadores:</span>
            <PrintCheck checked={d.sec7?.workerRisks === 'Sim'} label="Sim" />
            <PrintCheck checked={d.sec7?.workerRisks === 'Não'} label="Não" />
          </div>
          <p>
            <span className="font-semibold">Descrição dos riscos:</span>{' '}
            {d.sec7?.workerRisks === 'Sim' ? d.sec7?.riskDescription || 'Não especificado' : 'Não aplicável'}
          </p>
        </div>
      </section>

      {/* SECÇÃO 8 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          8. Observações Gerais do Técnico
        </h2>
        <p className="whitespace-pre-wrap">
          <span className="font-semibold">Registo de observações:</span>{' '}
          {d.sec8?.generalObservations || 'Sem observações adicionais.'}
        </p>
      </section>

      {/* SECÇÃO 9 */}
      <section className="mt-3.5 print-avoid-break">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          9. Conclusão da Vistoria
        </h2>
        <p className="mb-1">Após a avaliação efectuada, considera-se que o imóvel:</p>
        <div className="flex flex-col">
          {[
            'Está em condições para início dos trabalhos',
            'Necessita de trabalhos preparatórios',
            'Necessita de preparação especial para instalação de andaimes',
            'Necessita de medidas adicionais de segurança',
            'Necessita de nova avaliação técnica',
          ].map((c) => (
            <PrintCheck key={c} checked={(d.sec9?.conclusions ?? []).includes(c)} label={c} />
          ))}
        </div>
      </section>

      {/* SECÇÃO 10 */}
      <section className="mt-3.5">
        <h2 className="text-[11px] font-bold uppercase text-[#C2471F] border-b border-[#C2471F] pb-0.5 mb-1.5">
          10. Registo Fotográfico
        </h2>
        <div className="mb-2">
          <span className="font-semibold mr-2">Fotografias anexadas:</span>
          <PrintCheck checked={presentCats.has('fachada_frontal')} label="Fachada frontal" />
          <PrintCheck checked={presentCats.has('fachada_traseira')} label="Fachada traseira" />
          <PrintCheck checked={presentCats.has('lateral_direita')} label="Lateral direita" />
          <PrintCheck checked={presentCats.has('lateral_esquerda')} label="Lateral esquerda" />
          <PrintCheck checked={presentCats.has('condicoes_terreno')} label="Condições do terreno" />
          <PrintCheck checked={presentCats.has('zonas_dificil_acesso')} label="Zonas de difícil acesso" />
          <PrintCheck checked={presentCats.has('outros')} label="Outros" />
        </div>

        {(inspection.photos?.length ?? 0) > 0 && (
          <div className="grid grid-cols-2 gap-3 mb-3">
            {inspection.photos!.map((photo) => (
              <div key={photo.id} className="border border-neutral-300 p-2 bg-neutral-50 print-avoid-break">
                <AuthImage
                  fileId={photo.file_id}
                  alt={photo.caption || PHOTO_CATEGORY_LABELS[photo.category]}
                  className="w-full h-36 object-cover bg-white border border-neutral-200"
                />
                <p className="text-[10px] font-bold text-[#C2471F] mt-1">
                  {PHOTO_CATEGORY_LABELS[photo.category]}
                </p>
                <p className="text-[10px] text-neutral-900">{photo.caption || 'Sem legenda'}</p>
                <p className="text-[9px] font-mono text-neutral-500">
                  {new Date(photo.captured_at).toLocaleString('pt-PT')}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ASSINATURA, CARIMBO E CÓDIGO QR */}
      <section className="mt-4 grid grid-cols-12 border border-neutral-300 print-avoid-break">
        <div className="col-span-5 p-3 border-r border-neutral-300 flex flex-col justify-between">
          <p className="text-[9.5px] font-bold text-neutral-500 uppercase">Técnico Responsável / Assinatura</p>
          <div className="h-16 flex items-center justify-center my-1">
            {inspection.signature_file_id ? (
              <AuthImage
                fileId={inspection.signature_file_id}
                alt="Assinatura do técnico"
                className="max-h-14 object-contain"
              />
            ) : (
              <span className="text-[10px] text-neutral-400 italic">Sem assinatura</span>
            )}
          </div>
          <div className="border-t border-neutral-300 pt-1">
            <p className="font-bold text-[10.5px]">{inspection.technician_name}</p>
            <p className="text-[9.5px] text-neutral-500">Data: {formatDatePt(inspection.inspection_date)}</p>
          </div>
        </div>

        <div className="col-span-4 p-3 border-r border-neutral-300 flex flex-col justify-between">
          <p className="text-[9.5px] font-bold text-neutral-500 uppercase">Carimbo Institucional</p>
          <div className="h-16 flex items-center justify-center my-1">
            {inspection.stamp_file_id ? (
              <AuthImage
                fileId={inspection.stamp_file_id}
                alt="Carimbo institucional"
                className="max-h-14 object-contain"
              />
            ) : (
              <span className="text-[9.5px] text-neutral-400 italic text-center">
                {inspection.status === 'aprovada' || inspection.status === 'arquivada'
                  ? 'Sem carimbo activo'
                  : 'Aplicado após aprovação'}
              </span>
            )}
          </div>
          <div className="border-t border-neutral-300 pt-1">
            <p className="font-bold text-[10px]">
              {inspection.stamp_entity
                ? `${inspection.stamp_entity} (v${inspection.stamp_version ?? 1})`
                : 'N.WAYAMI · Direcção Técnica'}
            </p>
            <p className="text-[9.5px] text-neutral-500">
              {inspection.approved_by_name
                ? `Aprovado por: ${inspection.approved_by_name}`
                : `Estado: ${STATUS_LABELS[inspection.status]}`}
            </p>
          </div>
        </div>

        <div className="col-span-3 p-3 bg-neutral-50 flex flex-col items-center justify-between text-center">
          <p className="text-[9px] font-bold text-neutral-500 uppercase">Autenticação QR</p>
          {qrDataUrl ? (
            <img src={qrDataUrl} alt="Código QR de verificação" className="w-16 h-16 my-1" />
          ) : (
            <div className="w-16 h-16 bg-neutral-200 my-1" />
          )}
          <div>
            <p className="font-mono font-bold text-[10px]">{inspection.verification_code}</p>
            <p className="text-[9px] text-neutral-500">Emitido: {formatDatePt(new Date().toISOString())}</p>
          </div>
        </div>
      </section>

      {/* EXACT REFERENCE FOOTER */}
      <footer className="mt-6 print-avoid-break">
        <div className="flex items-center justify-center gap-1.5 text-[10.5px] text-neutral-800 py-1.5">
          <MapPin className="w-3.5 h-3.5 text-neutral-950 shrink-0" />
          <span>Centralidade do Kilamba, Quarteirão F, edifício 27, apartamento 91.</span>
        </div>
        <div className="bg-neutral-950 text-white px-4 py-2 flex flex-wrap items-center justify-between gap-3 text-[10px] font-semibold">
          <span className="inline-flex items-center gap-1.5">
            <span className="border border-white/70 px-1 text-[9px]">f</span>
            <span className="border border-white/70 px-1 text-[9px]">ig</span>
            <span className="border border-white/70 px-1 text-[9px]">in</span>
            <span># N.Wayami</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Phone className="w-3 h-3" />
            +244 972 614 886
          </span>
          <span className="inline-flex items-center gap-1">
            <Globe className="w-3 h-3" />
            www.nwayami.com
          </span>
          <span className="inline-flex items-center gap-1">
            <Mail className="w-3 h-3" />
            geral@nwayami.com
          </span>
        </div>
      </footer>
    </div>
  );
}

export function InspectionDocumentModal({ inspection, onClose }: InspectionDocumentModalProps) {
  const [viewTab, setViewTab] = useState<'document' | 'pdf'>('document');
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const verifyUrl = `${window.location.origin}/?verify=${encodeURIComponent(inspection.verification_code)}`;
    QRCode.toDataURL(verifyUrl, { margin: 1, width: 160 })
      .then(setQrDataUrl)
      .catch(() => {});
  }, [inspection.verification_code]);

  useEffect(() => {
    let active = true;
    let generatedUrl: string | null = null;
    setLoading(true);
    getInspectionPdfBlobUrl(inspection)
      .then((url) => {
        generatedUrl = url;
        if (active) setPdfUrl(url);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      if (generatedUrl) URL.revokeObjectURL(generatedUrl);
    };
  }, [inspection]);

  const handleCopyShareLink = async () => {
    const shareUrl = `${window.location.origin}/?verify=${encodeURIComponent(inspection.verification_code)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback ignored
    }
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 no-print">
        <div className="bg-white border border-neutral-200 rounded-xl w-full max-w-5xl h-[92vh] flex flex-col overflow-hidden">
          <div className="px-6 py-4 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-neutral-950">
                Documento Oficial · {inspection.inspection_number} (v{inspection.version})
              </h2>
              <p className="text-xs text-neutral-500 font-mono">
                Código de Autenticação QR: {inspection.verification_code}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-md mr-2">
                <button
                  type="button"
                  onClick={() => setViewTab('document')}
                  className={`px-3 py-1 text-xs font-semibold rounded transition-colors ${
                    viewTab === 'document' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600'
                  }`}
                >
                  Vista de Impressão
                </button>
                <button
                  type="button"
                  onClick={() => setViewTab('pdf')}
                  className={`px-3 py-1 text-xs font-semibold rounded transition-colors ${
                    viewTab === 'pdf' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600'
                  }`}
                >
                  PDF Gerado
                </button>
              </div>

              <button
                type="button"
                onClick={handleCopyShareLink}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-md transition-colors whitespace-nowrap"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Share2 className="w-3.5 h-3.5" />}
                {copied ? 'Ligação copiada' : 'Partilha controlada'}
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-md transition-colors whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                Imprimir
              </button>
              <button
                type="button"
                onClick={() => downloadInspectionPdf(inspection)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Descarregar PDF
              </button>
              {pdfUrl && (
                <a
                  href={pdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-neutral-700 hover:text-neutral-950"
                  title="Abrir PDF noutra janela"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 text-neutral-500 hover:text-neutral-950 rounded"
                aria-label="Fechar pré-visualização"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="flex-1 bg-neutral-100 p-4 overflow-y-auto">
            {viewTab === 'document' ? (
              <PrintableDocumentSheet inspection={inspection} qrDataUrl={qrDataUrl} />
            ) : loading ? (
              <div className="h-full flex items-center justify-center text-sm text-neutral-600">
                A gerar documento PDF institucional com fotografias, assinatura, carimbo e código QR...
              </div>
            ) : pdfUrl ? (
              <iframe
                id="pdf-preview-frame"
                src={pdfUrl}
                title={`Pré-visualização ${inspection.inspection_number}`}
                className="w-full h-full bg-white border border-neutral-300 rounded-md"
              />
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-red-700">
                Não foi possível gerar a pré-visualização do PDF.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Dedicated Portal for clean browser window.print() */}
      {createPortal(
        <div className="hidden print-sheet">
          <PrintableDocumentSheet inspection={inspection} qrDataUrl={qrDataUrl} />
        </div>,
        document.body
      )}
    </>
  );
}
