(() => {
  const limit = 3 * 1024 * 1024;
  const encoder = new TextEncoder();

  function imagePdf(bytes, width, height) {
    const scale = Math.min(595 / width, 842 / height, 1);
    const pageWidth = (width * scale).toFixed(3);
    const pageHeight = (height * scale).toFixed(3);
    const drawing = 'q '+pageWidth+' 0 0 '+pageHeight+' 0 0 cm /Image Do Q\n';
    const parts = [encoder.encode('%PDF-1.4\n')];
    const offsets = [0];
    let length = parts[0].length;
    function append(value) {
      const data = typeof value === 'string' ? encoder.encode(value) : value;
      parts.push(data);
      length += data.length;
    }
    function object(number, ...pieces) {
      offsets.push(length);
      append(number+' 0 obj\n');
      pieces.forEach(append);
      append('\nendobj\n');
    }
    object(1,'<< /Type /Catalog /Pages 2 0 R >>');
    object(2,'<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    object(3,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+pageWidth+' '+pageHeight+
      '] /Resources << /XObject << /Image 4 0 R >> >> /Contents 5 0 R >>');
    object(4,'<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+bytes.length+' >>\nstream\n',bytes,'\nendstream');
    object(5,'<< /Length '+drawing.length+' >>\nstream\n'+drawing+'endstream');
    const index = length;
    append('xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(pos=>String(pos).padStart(10,'0')+' 00000 n \n').join('')+
      'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+index+'\n%%EOF\n');
    return new Blob(parts,{type:'application/pdf'});
  }

  async function prepareSupplierDocument(file) {
    if (!file || file.size < 5 || file.size > 25 * 1024 * 1024) throw Error('Select a PDF or JPG file up to 25 MiB.');
    const header = new Uint8Array(await file.slice(0,5).arrayBuffer());
    let pdf = file;
    if (header[0]===255 && header[1]===216 && header[2]===255) {
      const bitmap = await createImageBitmap(file,{imageOrientation:'from-image'});
      try {
        const scale = Math.min(1,2200 / Math.max(bitmap.width,bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1,Math.round(bitmap.width * scale));
        canvas.height = Math.max(1,Math.round(bitmap.height * scale));
        canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
        const jpeg = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',0.84));
        if (!jpeg) throw Error('This JPG could not be prepared.');
        pdf = imagePdf(new Uint8Array(await jpeg.arrayBuffer()),canvas.width,canvas.height);
      } finally {
        bitmap.close();
      }
    } else if (String.fromCharCode(...header)!=='%PDF-') {
      throw Error('Select a valid PDF or JPG file.');
    }
    if (pdf.size>limit) throw Error('Prepared PDF must be 3 MiB or smaller.');
    return pdf;
  }
  window.prepareSupplierDocument=prepareSupplierDocument;
})();
