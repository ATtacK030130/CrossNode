import type { Terminal } from '@xterm/xterm';

/** Authorize xterm's generated styles without enabling arbitrary inline styles. */
export function terminalDocument(source: Document = document): Document {
  const nonce = source.querySelector<HTMLMetaElement>('meta[name="crossnode-style-nonce"]')?.content;
  if (!nonce) return source;
  return new Proxy(source, {
    get(target, property) {
      if (property === 'createElement') return (name: string, options?: ElementCreationOptions) => {
        const element = target.createElement(name, options);
        if (name.toLowerCase() === 'style') element.setAttribute('nonce', nonce);
        if (name.toLowerCase() === 'span') {
          // xterm's DOM renderer writes generated RGB/contrast declarations via
          // setAttribute. Apply them through CSSOM, like its other sizing styles,
          // without permitting inline style attributes throughout the Owner UI.
          const setAttribute=element.setAttribute.bind(element);
          element.setAttribute=(attribute,value)=>{
            if(attribute.toLowerCase()==='style')element.style.cssText=value;
            else setAttribute(attribute,value);
          };
        }
        return element;
      };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function bindTerminalRendererDocument(terminal: Terminal): void {
  // Pinned xterm 6.0.0 passes global document to DomRendererRowFactory even when
  // documentOverride is supplied. Repair only this terminal's factory; do not
  // patch Document/HTMLElement prototypes or relax the Owner CSP.
  const instance=terminal as unknown as {_core?:{_renderService?:{_renderer?:{value?:{_rowFactory?:{_document:Document}}}}}};
  const factory=instance._core?._renderService?._renderer?.value?._rowFactory;
  if(factory)factory._document=terminalDocument();
}

export function openTerminal(terminal:Terminal,element:HTMLElement):void {
  // Install the document before open's first paint, not after the initial blank
  // cells have already attempted to write color attributes.
  const service=(terminal as unknown as {_core:{_instantiationService:{createInstance:(...args:any[])=>any}}})._core._instantiationService;
  const original=service.createInstance,document=terminalDocument();
  service.createInstance=function(...args:any[]){
    const instance=original.apply(this,args);
    // CoreBrowserTerminal's 6.0.0 nullish/conditional expression also falls
    // back to window.document for the viewport service despite the override.
    if(instance?.mainDocument===globalThis.document)instance.mainDocument=document;
    if(instance?._rowFactory)instance._rowFactory._document=document;
    if(instance&&typeof instance.createRow==='function'&&'_document'in instance)instance._document=document;
    return instance;
  };
  try{terminal.open(element);bindTerminalRendererDocument(terminal);}
  finally{service.createInstance=original;}
}
