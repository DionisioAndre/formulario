import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import { fetchProtectedFileDataUrl } from './api.ts';
import {
  PHOTO_CATEGORY_LABELS,
  STATUS_LABELS,
  type InspectionRecord,
  type PaintRating,
} from '../types/vistoria.ts';

let cachedLogoDataUrl: string | null = null;

async function getNwayamiLogoDataUrl(): Promise<string | null> {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  try {
    const res = await fetch('/assets/nwayami-logo.png');
    if (!res.ok) return null;
    const blob = await res.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Falha ao ler logótipo.'));
      reader.readAsDataURL(blob);
    });
    cachedLogoDataUrl = dataUrl;
    return dataUrl;
  } catch {
    return null;
  }
}

function formatDatePt(iso: string | null | undefined): string {
  if (!iso) return '____ / ____ / ______';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatDateTimePt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function buildInspectionPdf(inspection: InspectionRecord): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await getNwayamiLogoDataUrl();

  const pageW = 210;
  const pageH = 297;
  const margin = 14;
  const contentW = pageW - margin * 2;
  const headerBottomY = 39;
  const footerTopY = pageH - 25;

  const BRAND_ORANGE: [number, number, number] = [194, 71, 31];
  const BLACK: [number, number, number] = [20, 22, 26];
  const MUTED: [number, number, number] = [90, 96, 108];
  const BORDER: [number, number, number] = [203, 213, 225];
  const SURFACE: [number, number, number] = [248, 250, 252];

  const drawCheckbox = (x: number, yTop: number, checked: boolean) => {
    const size = 2.8;
    doc.setDrawColor(...BLACK);
    doc.setLineWidth(0.25);
    if (checked) {
      doc.setFillColor(...BRAND_ORANGE);
      doc.rect(x, yTop, size, size, 'FD');
      doc.setDrawColor(255, 255, 255);
      doc.setLineWidth(0.4);
      doc.line(x + 0.5, yTop + 1.4, x + 1.15, yTop + 2.15);
      doc.line(x + 1.15, yTop + 2.15, x + 2.35, yTop + 0.65);
      doc.setDrawColor(...BLACK);
      doc.setLineWidth(0.25);
    } else {
      doc.setFillColor(255, 255, 255);
      doc.rect(x, yTop, size, size, 'FD');
    }
  };

  const drawPageChrome = (pageNum: number) => {
    // --- EXACT REFERENCE HEADER ---
    if (logoDataUrl) {
      doc.addImage(logoDataUrl, 'PNG', margin, 9, 32, 20, undefined, 'FAST');
    } else {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.setTextColor(...BRAND_ORANGE);
      doc.text('N.WAYAMI', margin, 19);
      doc.setFontSize(6);
      doc.setTextColor(...BLACK);
      doc.text('COMÉRCIO GERAL E PRESTAÇÃO DE SERVIÇOS', margin, 22.5);
    }

    // Right-aligned title & subtitle matching the reference PDF
    const mainTitle =
      inspection.template_title && inspection.template_title.includes('—')
        ? inspection.template_title.split('—')[0].trim().toUpperCase()
        : 'FICHA DE VISTORIA TÉCNICA';
    const subTitle =
      inspection.template_title && inspection.template_title.includes('—')
        ? `${inspection.template_title.split('—')[1].trim().toUpperCase()} | ${inspection.condominium.toUpperCase()}`
        : `TRABALHOS DE PINTURA EXTERIOR | ${inspection.condominium.toUpperCase()}`;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(...BLACK);
    doc.text(mainTitle, pageW - margin, 17.5, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(...BRAND_ORANGE);
    doc.text(subTitle, pageW - margin, 22.5, { align: 'right' });

    // Subtle document identification metadata line
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...MUTED);
    doc.text(
      `N.º ${inspection.inspection_number}  ·  Versão ${inspection.version}  ·  Estado: ${STATUS_LABELS[inspection.status]}`,
      pageW - margin,
      27.2,
      { align: 'right' }
    );

    // Header bottom rule
    doc.setDrawColor(...BORDER);
    doc.setLineWidth(0.3);
    doc.line(margin, 33, pageW - margin, 33);

    // --- EXACT REFERENCE FOOTER ---
    // Location line above black bar
    const addrY = pageH - 18.5;
    const addrText = 'Centralidade do Kilamba, Quarteirão F, edifício 27, apartamento 91.';
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const addrW = doc.getTextWidth(addrText);
    const pinX = (pageW - addrW) / 2 - 4;

    // Minimal location pin icon
    doc.setFillColor(...BLACK);
    doc.circle(pinX, addrY - 1.5, 1.3, 'F');
    doc.setFillColor(255, 255, 255);
    doc.circle(pinX, addrY - 1.5, 0.5, 'F');
    doc.setTextColor(...BLACK);
    doc.text(addrText, (pageW - addrW) / 2 + 1, addrY);

    // Full-width black footer bar
    const barY = pageH - 14.5;
    const barH = 10.5;
    doc.setFillColor(...BLACK);
    doc.rect(0, barY, pageW, barH, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);

    // Social box + # N.Wayami
    doc.setDrawColor(255, 255, 255);
    doc.setLineWidth(0.25);
    doc.rect(margin, barY + 2.8, 3.6, 3.6);
    doc.rect(margin + 4.2, barY + 2.8, 3.6, 3.6);
    doc.rect(margin + 8.4, barY + 2.8, 3.6, 3.6);
    doc.setFontSize(6.2);
    doc.text('f', margin + 1.3, barY + 5.6);
    doc.text('in', margin + 9.2, barY + 5.6);
    doc.circle(margin + 6, barY + 4.6, 0.9);
    doc.setFontSize(7.8);
    doc.text('# N.Wayami', margin + 14, barY + 6);

    // Phone
    doc.text('+244 972 614 886', 64, barY + 6);
    // Website
    doc.text('www.nwayami.com', 108, barY + 6);
    // Email
    doc.text('geral@nwayami.com', 152, barY + 6);

    // Subtle page counter at very bottom margin
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...MUTED);
    doc.text(`Página ${pageNum}`, pageW - margin, pageH - 1.5, { align: 'right' });
  };

  let currentPage = 1;
  drawPageChrome(currentPage);
  let y = headerBottomY;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > footerTopY) {
      doc.addPage();
      currentPage += 1;
      drawPageChrome(currentPage);
      y = headerBottomY;
    }
  };

  const drawSectionHeading = (title: string) => {
    ensureSpace(10);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...BRAND_ORANGE);
    doc.text(title.toUpperCase(), margin, y + 3.5);
    doc.setDrawColor(...BRAND_ORANGE);
    doc.setLineWidth(0.45);
    doc.line(margin, y + 5, pageW - margin, y + 5);
    y += 7.5;
  };

  const drawGridRow = (cells: { label: string; value: string; widthPct: number }[]) => {
    const prepared = cells.map((c) => {
      const boxW = (contentW * c.widthPct) / 100;
      const text = `${c.label}: ${c.value || '—'}`;
      const lines = doc.splitTextToSize(text, boxW - 4);
      return { ...c, boxW, lines };
    });
    const maxLines = Math.max(1, ...prepared.map((p) => p.lines.length));
    const rowH = Math.max(6.5, maxLines * 3.8 + 2.8);
    ensureSpace(rowH + 1);

    let x = margin;
    for (const p of prepared) {
      doc.setDrawColor(...BORDER);
      doc.setLineWidth(0.25);
      doc.setFillColor(255, 255, 255);
      doc.rect(x, y, p.boxW, rowH, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(...BLACK);
      const labelPrefix = `${p.label}: `;
      const labelW = doc.getTextWidth(labelPrefix);
      if (p.lines.length === 1 && labelW < p.boxW - 6) {
        doc.text(labelPrefix, x + 2, y + 4.4);
        doc.setFont('helvetica', 'normal');
        doc.text(p.value || '—', x + 2 + labelW, y + 4.4);
      } else {
        doc.setFont('helvetica', 'normal');
        doc.text(p.lines, x + 2, y + 4.2);
      }
      x += p.boxW;
    }
    y += rowH;
  };

  const drawInlineCheckboxList = (
    prefixLabel: string,
    options: string[],
    selected: string[],
    otherText?: string
  ) => {
    ensureSpace(12);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...BLACK);
    doc.text(prefixLabel, margin, y + 3.5);
    let cursorX = margin + doc.getTextWidth(prefixLabel) + 3;
    let lineY = y + 3.5;

    doc.setFont('helvetica', 'normal');
    for (const opt of options) {
      const isOther = opt === 'Outro' || opt === 'Outros';
      const displayLabel = isOther && otherText ? `${opt}: ${otherText}` : opt;
      const itemW = 3.5 + doc.getTextWidth(displayLabel) + 5;
      if (cursorX + itemW > pageW - margin) {
        lineY += 5.2;
        ensureSpace(6);
        cursorX = margin;
      }
      drawCheckbox(cursorX, lineY - 2.4, selected.includes(opt));
      doc.text(displayLabel, cursorX + 3.8, lineY);
      cursorX += itemW;
    }
    y = lineY + 3.5;
  };

  const drawTextLine = (label: string, value: string) => {
    const fullText = `${label}: ${value || '—'}`;
    const lines = doc.splitTextToSize(fullText, contentW);
    const h = Math.max(5.5, lines.length * 4 + 2);
    ensureSpace(h);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...BLACK);
    const prefix = `${label}: `;
    const pw = doc.getTextWidth(prefix);
    if (lines.length === 1 && pw < contentW - 10) {
      doc.text(prefix, margin, y + 3.5);
      doc.setFont('helvetica', 'normal');
      doc.text(value || '—', margin + pw, y + 3.5);
    } else {
      doc.setFont('helvetica', 'normal');
      doc.text(lines, margin, y + 3.5);
    }
    y += h;
  };

  // --- BODY SECTIONS ---
  const d = inspection.data;

  // 1. IDENTIFICAÇÃO DO IMÓVEL
  drawSectionHeading('1. Identificação do Imóvel');
  drawGridRow([
    { label: 'N.º da casa', value: d.sec1?.houseNumber || inspection.house_number, widthPct: 42 },
    { label: 'Rua / Avenida', value: d.sec1?.street || inspection.street, widthPct: 58 },
  ]);
  drawGridRow([
    { label: 'Data da vistoria', value: formatDatePt(d.sec1?.inspectionDate || inspection.inspection_date), widthPct: 42 },
    { label: 'Técnico responsável', value: d.sec1?.technicianName || inspection.technician_name, widthPct: 58 },
  ]);
  y += 3;

  // 2. CARACTERÍSTICAS DA RESIDÊNCIA
  drawSectionHeading('2. Características da Residência');
  drawInlineCheckboxList(
    'Tipo de residência:',
    ['Moradia térrea', '1.º andar', '2 pisos', 'Edifício com mais de 2 pisos', 'Outro'],
    d.sec2?.residenceType ? [d.sec2.residenceType] : [],
    d.sec2?.residenceTypeOther
  );
  drawGridRow([
    { label: 'N.º de pisos', value: d.sec2?.floors || '—', widthPct: 22 },
    { label: 'Altura aproximada', value: d.sec2?.approxHeightM ? `${d.sec2.approxHeightM} m` : '—', widthPct: 28 },
    { label: 'N.º de fachadas', value: d.sec2?.facadesCount || '—', widthPct: 24 },
    { label: 'Área de pintura', value: d.sec2?.paintAreaSqm ? `${d.sec2.paintAreaSqm} m²` : '—', widthPct: 26 },
  ]);
  y += 3;

  // 3. ESTADO ACTUAL DA PINTURA EXTERIOR
  drawSectionHeading('3. Estado Actual da Pintura Exterior');
  ensureSpace(42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...BLACK);
  doc.text('Avaliação das condições das superfícies exteriores:', margin, y + 3);
  y += 5;

  // Table header (black bar matching reference PDF)
  const col1W = contentW * 0.49;
  const colOptW = (contentW * 0.51) / 3;
  doc.setFillColor(...BLACK);
  doc.rect(margin, y, contentW, 6.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(255, 255, 255);
  doc.text('Elemento a avaliar', margin + 2, y + 4.4);
  doc.text('Bom', margin + col1W + colOptW * 0.5, y + 4.4, { align: 'center' });
  doc.text('Razoável', margin + col1W + colOptW * 1.5, y + 4.4, { align: 'center' });
  doc.text('Mau', margin + col1W + colOptW * 2.5, y + 4.4, { align: 'center' });
  y += 6.5;

  const evalItems: { label: string; rating: PaintRating }[] = [
    { label: 'Pintura das fachadas', rating: d.sec3?.elements?.pintura_fachadas || '' },
    { label: 'Paredes exteriores', rating: d.sec3?.elements?.paredes_exteriores || '' },
    { label: 'Muros exteriores', rating: d.sec3?.elements?.muros_exteriores || '' },
    { label: 'Colunas e pilares', rating: d.sec3?.elements?.colunas_pilares || '' },
    { label: 'Beirais e platibandas', rating: d.sec3?.elements?.beirais_platibandas || '' },
    { label: 'Portões e grades', rating: d.sec3?.elements?.portoes_grades || '' },
  ];

  for (const item of evalItems) {
    ensureSpace(6.2);
    doc.setDrawColor(...BORDER);
    doc.setFillColor(255, 255, 255);
    doc.rect(margin, y, col1W, 6, 'FD');
    doc.rect(margin + col1W, y, colOptW, 6, 'FD');
    doc.rect(margin + col1W + colOptW, y, colOptW, 6, 'FD');
    doc.rect(margin + col1W + colOptW * 2, y, colOptW, 6, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...BLACK);
    doc.text(item.label, margin + 2, y + 4.2);

    drawCheckbox(margin + col1W + colOptW * 0.5 - 1.4, y + 1.6, item.rating === 'Bom');
    drawCheckbox(margin + col1W + colOptW * 1.5 - 1.4, y + 1.6, item.rating === 'Razoável');
    drawCheckbox(margin + col1W + colOptW * 2.5 - 1.4, y + 1.6, item.rating === 'Mau');
    y += 6;
  }
  y += 2;

  drawInlineCheckboxList(
    'Problemas identificados:',
    [
      'Tinta descascada',
      'Fissuras / rachaduras',
      'Humidade',
      'Manchas de infiltração',
      'Bolor / fungos',
      'Desgaste da pintura',
      'Reboco danificado',
      'Salitre',
      'Outros',
    ],
    d.sec3?.problems ?? [],
    d.sec3?.problemsOther
  );
  drawInlineCheckboxList(
    'Estado geral:',
    ['Bom', 'Pequenos reparos', 'Preparação profunda', 'Remoção da tinta antiga'],
    d.sec3?.generalState ? [d.sec3.generalState] : []
  );
  y += 2.5;

  // 4. CONDIÇÕES DE ACESSO PARA APLICAÇÃO DE ANDAIMES
  drawSectionHeading('4. Condições de Acesso para Aplicação de Andaimes');
  drawInlineCheckboxList(
    'Espaço para montagem:',
    ['Sim', 'Não', 'Parcialmente'],
    d.sec4?.assemblySpace ? [d.sec4.assemblySpace] : []
  );
  drawInlineCheckboxList(
    'Acesso à residência:',
    ['Fácil', 'Condicionado', 'Difícil'],
    d.sec4?.residenceAccess ? [d.sec4.residenceAccess] : []
  );
  drawInlineCheckboxList(
    'Tipo de acesso:',
    ['Frente', 'Lateral direita', 'Lateral esquerda', 'Traseira', 'Terreno vizinho mediante autorização'],
    d.sec4?.accessTypes ?? []
  );
  drawInlineCheckboxList(
    'Obstáculos no local:',
    ['Árvores', 'Cabos eléctricos', 'Muros', 'Passeios', 'Telhados / coberturas', 'Tubagens', 'Outros'],
    d.sec4?.obstacles ?? [],
    d.sec4?.obstaclesOther
  );
  drawInlineCheckboxList(
    'Necessidade de andaimes:',
    ['Sim', 'Não', 'Apenas em determinadas zonas'],
    d.sec4?.scaffoldNeeded ? [d.sec4.scaffoldNeeded] : []
  );
  drawInlineCheckboxList(
    'Equipamento necessário:',
    ['Andaime convencional', 'Móvel', 'Escada profissional', 'Plataforma elevatória', 'Outro'],
    d.sec4?.equipmentNeeded ?? [],
    d.sec4?.equipmentOther
  );
  drawTextLine('Observações sobre o acesso', d.sec4?.accessNotes || 'Sem observações.');
  y += 2.5;

  // 5. ESTADO DE INCLINAÇÃO E CONDIÇÕES DO SOLO
  drawSectionHeading('5. Estado de Inclinação e Condições do Solo');
  drawInlineCheckboxList(
    'Inclinação do terreno:',
    ['Plano', 'Ligeiramente inclinado', 'Moderadamente inclinado', 'Muito inclinado'],
    d.sec5?.slope ? [d.sec5.slope] : []
  );
  drawInlineCheckboxList(
    'Tipo de superfície:',
    ['Terra', 'Cimento', 'Betão', 'Pavimento / calçada', 'Areia', 'Outro'],
    d.sec5?.surfaceType ?? [],
    d.sec5?.surfaceOther
  );
  drawInlineCheckboxList(
    'Estabilidade do solo:',
    ['Firme e estável', 'Irregular', 'Escorregadio', 'Arenoso / solto', 'Risco de abatimento'],
    d.sec5?.stability ? [d.sec5.stability] : []
  );
  drawInlineCheckboxList('Desníveis no terreno:', ['Sim', 'Não'], d.sec5?.terrainUneven ? [d.sec5.terrainUneven] : []);
  drawInlineCheckboxList(
    'Acumulação de água:',
    ['Sim', 'Não'],
    d.sec5?.waterAccumulation ? [d.sec5.waterAccumulation] : []
  );
  drawInlineCheckboxList(
    'Necessita de preparação / nivelamento:',
    ['Sim', 'Não'],
    d.sec5?.levelingNeeded ? [d.sec5.levelingNeeded] : []
  );
  drawTextLine('Observações sobre o terreno', d.sec5?.terrainNotes || 'Sem observações.');
  y += 2.5;

  // 6. TRABALHOS COMPLEMENTARES NECESSÁRIOS
  drawSectionHeading('6. Trabalhos Complementares Necessários');
  const compPairs: [string, string | null][] = [
    ['Lavagem das fachadas', 'Raspagem da tinta antiga'],
    ['Lixagem das paredes', 'Tratamento de fissuras'],
    ['Reparação do reboco', 'Tratamento de humidade'],
    ['Aplicação de primário / selante', 'Aplicação de massa'],
    ['Protecção de portas e janelas', 'Protecção de pavimentos e jardins'],
    ['Outros', null],
  ];
  const halfW = contentW / 2;
  for (const [left, right] of compPairs) {
    ensureSpace(6.2);
    if (right) {
      doc.setDrawColor(...BORDER);
      doc.rect(margin, y, halfW, 6);
      doc.rect(margin + halfW, y, halfW, 6);

      drawCheckbox(margin + 2, y + 1.6, (d.sec6?.complementaryWorks ?? []).includes(left));
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...BLACK);
      doc.text(left, margin + 6.5, y + 4.2);

      drawCheckbox(margin + halfW + 2, y + 1.6, (d.sec6?.complementaryWorks ?? []).includes(right));
      doc.text(right, margin + halfW + 6.5, y + 4.2);
    } else {
      doc.setDrawColor(...BORDER);
      doc.rect(margin, y, contentW, 6);
      drawCheckbox(margin + 2, y + 1.6, (d.sec6?.complementaryWorks ?? []).includes(left));
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...BLACK);
      const otherLabel = d.sec6?.complementaryOther ? `Outros: ${d.sec6.complementaryOther}` : 'Outros';
      doc.text(otherLabel, margin + 6.5, y + 4.2);
    }
    y += 6;
  }
  y += 3;

  // 7. CONDIÇÕES DE SEGURANÇA E LOGÍSTICA
  drawSectionHeading('7. Condições de Segurança e Logística');
  drawInlineCheckboxList(
    'Espaço para armazenamento de materiais:',
    ['Sim', 'Não'],
    d.sec7?.storageSpace ? [d.sec7.storageSpace] : []
  );
  drawInlineCheckboxList('Acesso a água:', ['Sim', 'Não'], d.sec7?.waterAccess ? [d.sec7.waterAccess] : []);
  drawInlineCheckboxList(
    'Acesso à energia eléctrica:',
    ['Sim', 'Não'],
    d.sec7?.electricAccess ? [d.sec7.electricAccess] : []
  );
  drawInlineCheckboxList(
    'Estacionamento para viatura de apoio:',
    ['Sim', 'Não'],
    d.sec7?.supportParking ? [d.sec7.supportParking] : []
  );
  drawInlineCheckboxList(
    'Riscos identificados para os trabalhadores:',
    ['Sim', 'Não'],
    d.sec7?.workerRisks ? [d.sec7.workerRisks] : []
  );
  drawTextLine(
    'Descrição dos riscos',
    d.sec7?.workerRisks === 'Sim' ? d.sec7?.riskDescription || 'Não especificado' : 'Não aplicável'
  );
  y += 2.5;

  // 8. OBSERVAÇÕES GERAIS DO TÉCNICO
  drawSectionHeading('8. Observações Gerais do Técnico');
  drawTextLine('Registo de observações', d.sec8?.generalObservations || 'Sem observações adicionais.');
  y += 2.5;

  // 9. CONCLUSÃO DA VISTORIA
  drawSectionHeading('9. Conclusão da Vistoria');
  ensureSpace(26);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...BLACK);
  doc.text('Após a avaliação efectuada, considera-se que o imóvel:', margin, y + 3.2);
  y += 5;
  const conclusions = [
    'Está em condições para início dos trabalhos',
    'Necessita de trabalhos preparatórios',
    'Necessita de preparação especial para instalação de andaimes',
    'Necessita de medidas adicionais de segurança',
    'Necessita de nova avaliação técnica',
  ];
  for (const c of conclusions) {
    ensureSpace(5);
    drawCheckbox(margin, y + 0.5, (d.sec9?.conclusions ?? []).includes(c));
    doc.text(c, margin + 4.5, y + 2.9);
    y += 4.8;
  }
  y += 2.5;

  // 10. REGISTO FOTOGRÁFICO
  const photos = inspection.photos ?? [];
  drawSectionHeading('10. Registo Fotográfico');
  const presentCats = new Set(photos.map((p) => p.category));
  drawInlineCheckboxList(
    'Fotografias anexadas:',
    [
      'Fachada frontal',
      'Fachada traseira',
      'Lateral direita',
      'Lateral esquerda',
      'Condições do terreno',
      'Zonas de difícil acesso',
      'Outros',
    ],
    [
      ...(presentCats.has('fachada_frontal') ? ['Fachada frontal'] : []),
      ...(presentCats.has('fachada_traseira') ? ['Fachada traseira'] : []),
      ...(presentCats.has('lateral_direita') ? ['Lateral direita'] : []),
      ...(presentCats.has('lateral_esquerda') ? ['Lateral esquerda'] : []),
      ...(presentCats.has('condicoes_terreno') ? ['Condições do terreno'] : []),
      ...(presentCats.has('zonas_dificil_acesso') ? ['Zonas de difícil acesso'] : []),
      ...(presentCats.has('outros') ? ['Outros'] : []),
    ]
  );

  if (photos.length > 0) {
    const colW = (contentW - 4) / 2;
    const cardH = 54;
    for (let i = 0; i < photos.length; i += 2) {
      ensureSpace(cardH + 4);
      for (let col = 0; col < 2; col++) {
        const photo = photos[i + col];
        if (!photo) continue;
        const x = margin + col * (colW + 4);

        doc.setDrawColor(...BORDER);
        doc.setFillColor(...SURFACE);
        doc.rect(x, y, colW, cardH, 'FD');

        try {
          const dataUrl = await fetchProtectedFileDataUrl(photo.file_id);
          const format = dataUrl.includes('image/png') ? 'PNG' : 'JPEG';
          doc.addImage(dataUrl, format, x + 2, y + 2, colW - 4, 36, undefined, 'FAST');
        } catch {
          doc.setFontSize(8);
          doc.setTextColor(...MUTED);
          doc.text('Imagem indisponível', x + colW / 2, y + 20, { align: 'center' });
        }

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(...BRAND_ORANGE);
        doc.text(PHOTO_CATEGORY_LABELS[photo.category] || photo.category, x + 2.5, y + 42);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(...BLACK);
        const cap = doc.splitTextToSize(photo.caption || 'Sem legenda', colW - 5).slice(0, 2);
        doc.text(cap, x + 2.5, y + 46);

        doc.setFontSize(6.5);
        doc.setTextColor(...MUTED);
        doc.text(formatDateTimePt(photo.captured_at), x + 2.5, y + 52);
      }
      y += cardH + 4;
    }
  }

  // --- ASSINATURA, CARIMBO INSTITUCIONAL E CÓDIGO QR ---
  ensureSpace(46);
  y += 2;
  const boxH = 40;
  const sigBoxW = contentW * 0.37;
  const stampBoxW = contentW * 0.37;
  const qrBoxW = contentW * 0.26;

  // Box 1: Technician Signature
  doc.setDrawColor(...BORDER);
  doc.setFillColor(255, 255, 255);
  doc.rect(margin, y, sigBoxW, boxH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...MUTED);
  doc.text('TÉCNICO RESPONSÁVEL / ASSINATURA', margin + 3, y + 4.5);

  if (inspection.signature_file_id) {
    try {
      const sigDataUrl = await fetchProtectedFileDataUrl(inspection.signature_file_id);
      const sigFormat = sigDataUrl.includes('image/jpeg') ? 'JPEG' : 'PNG';
      doc.addImage(sigDataUrl, sigFormat, margin + 6, y + 6.5, sigBoxW - 12, 20, undefined, 'FAST');
    } catch {
      // Ignore
    }
  }
  doc.setDrawColor(...BORDER);
  doc.line(margin + 4, y + 28, margin + sigBoxW - 4, y + 28);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...BLACK);
  doc.text(inspection.technician_name, margin + 4, y + 32.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  doc.setTextColor(...MUTED);
  doc.text(`Data: ${formatDatePt(inspection.inspection_date)}`, margin + 4, y + 36.8);

  // Box 2: Institutional Stamp
  const stampX = margin + sigBoxW;
  doc.setDrawColor(...BORDER);
  doc.setFillColor(255, 255, 255);
  doc.rect(stampX, y, stampBoxW, boxH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...MUTED);
  doc.text('CARIMBO INSTITUCIONAL', stampX + 3, y + 4.5);

  if (inspection.stamp_file_id) {
    try {
      const stampDataUrl = await fetchProtectedFileDataUrl(inspection.stamp_file_id);
      const stampFormat = stampDataUrl.includes('image/jpeg') ? 'JPEG' : 'PNG';
      doc.addImage(stampDataUrl, stampFormat, stampX + 12, y + 6, stampBoxW - 24, 21, undefined, 'FAST');
    } catch {
      // Ignore
    }
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.text(
      inspection.status === 'aprovada' || inspection.status === 'arquivada'
        ? 'Sem carimbo activo na emissão'
        : 'Aplicado após aprovação final',
      stampX + stampBoxW / 2,
      y + 18,
      { align: 'center' }
    );
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.3);
  doc.setTextColor(...BLACK);
  doc.text(
    inspection.stamp_entity ? `${inspection.stamp_entity} (v${inspection.stamp_version ?? 1})` : 'N.WAYAMI · Direcção Técnica',
    stampX + 4,
    y + 32.5
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  doc.setTextColor(...MUTED);
  doc.text(
    inspection.approved_by_name ? `Aprovado por: ${inspection.approved_by_name}` : `Estado: ${STATUS_LABELS[inspection.status]}`,
    stampX + 4,
    y + 36.8
  );

  // Box 3: QR Verification
  const qrX = stampX + stampBoxW;
  doc.setDrawColor(...BORDER);
  doc.setFillColor(...SURFACE);
  doc.rect(qrX, y, qrBoxW, boxH, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(...MUTED);
  doc.text('AUTENTICAÇÃO QR', qrX + qrBoxW / 2, y + 4.5, { align: 'center' });

  const verifyUrl = `${window.location.origin}/?verify=${encodeURIComponent(inspection.verification_code)}`;
  try {
    const qrDataUrl = await QRCode.toDataURL(verifyUrl, { margin: 1, width: 180 });
    doc.addImage(qrDataUrl, 'PNG', qrX + (qrBoxW - 22) / 2, y + 6.5, 22, 22);
  } catch {
    // Ignore
  }

  doc.setFont('courier', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(...BLACK);
  doc.text(inspection.verification_code, qrX + qrBoxW / 2, y + 32.5, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.setTextColor(...MUTED);
  doc.text(`Emitido: ${formatDatePt(new Date().toISOString())}`, qrX + qrBoxW / 2, y + 36.8, { align: 'center' });

  return doc;
}

export async function downloadInspectionPdf(inspection: InspectionRecord): Promise<void> {
  const doc = await buildInspectionPdf(inspection);
  doc.save(`${inspection.inspection_number}_v${inspection.version}.pdf`);
}

export async function getInspectionPdfBlobUrl(inspection: InspectionRecord): Promise<string> {
  const doc = await buildInspectionPdf(inspection);
  const blob = doc.output('blob');
  return URL.createObjectURL(blob);
}
