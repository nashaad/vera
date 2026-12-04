cases = {
    "paragraph":"Crow", "heading":"### Crow", "bullet":"- Crow", "ordered":"1. Crow",
    "task":"- [ ] Crow", "quote":"> Crow", "callout":"> [!note]\n> Crow",
    "title":"> [!note] Crow\n> Body", "foldable":"> [!tip]+ Tip\n> Crow",
    "column":"> [!col]\n>> [!col-md]\n>> Crow\n>\n>> [!col-md]\n>> Port",
    "header":"| Crow | Port |\n| -- | -- |\n| A | B |",
    "cell":"| A | B |\n| -- | -- |\n| Port | Crow |",
    "highlight":"==Crow==", "strike":"~~Crow~~", "inline code":"`Crow`",
    "code block":"```python\nCrow\n```", "external link":"[Crow](https://example.org)",
    "wiki link":"[[#End|Crow]]", "footnote definition":"[^watch]: Crow",
    "image":"![Crow](reef-chart.png)", "divider":"---"
}
def hit(page):
    return page.locator(".cm-content").evaluate("""root=>{
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()){
        const node=walker.currentNode, i=node.textContent.indexOf('Crow');
        if(i<0)continue;
        const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+4);
        const r=range.getBoundingClientRect();if(r.width)return [r.x+r.width/2,r.y+r.height/2];
      }
    }""")
