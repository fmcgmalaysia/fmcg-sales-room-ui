export async function packingProductOrder({company,department,view,access,input,fetchPointbase,sortRows}){
 if(department!=='WAREHOUSE'||typeof input.id!=='string'||!input.id||input.id.length>160)throw Error('Select an active Warehouse Desk.');
 const list=view.lists.find(row=>row.id===input.id);
 if(!list?.desk||list.company!==company||list.batchComplete||list.status==='CANCELLED'||list.currentAuthorization===false||!access.can('VIEW',list.customerId))throw Error('The Warehouse Desk is unavailable.');
 const rows=list.lines.map(line=>({...line,id:line.taskId}));
 const barcodes=[...new Set(rows.map(row=>row.barcode).filter(Boolean))],metadata=new Map();
 for(let offset=0;offset<barcodes.length;offset+=300){
  const batch=barcodes.slice(offset,offset+300),source=await fetchPointbase(batch);
  for(const barcode of batch){
   const product=source?.[barcode];
   if(product?.unitBarcode===barcode&&product.sortNo&&product.source?.sheetName)metadata.set(barcode,{category:product.source.sheetName,sortNo:product.sortNo});
  }
 }
 return {company,id:list.id,taskIds:sortRows(rows,metadata).map(row=>row.id),matched:metadata.size};
}

