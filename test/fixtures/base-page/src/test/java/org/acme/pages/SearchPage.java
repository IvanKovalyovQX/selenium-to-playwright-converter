package org.acme.pages;
import org.openqa.selenium.*;
public class SearchPage extends BasePage {
    private static final By QUERY = By.name("q");
    private static final By SUBMIT = By.cssSelector("button.search");
    private static final By RESULT_COUNT = By.id("result-count");
    private static final By FIRST_RESULT = By.xpath("(//div[@class='result'])[1]//a");
    public SearchPage(WebDriver driver) { super(driver); }
    public SearchPage open() { driver.get(Urls.BASE + "/search"); return this; }
    public SearchPage searchFor(String term) { type(QUERY, term); click(SUBMIT); return this; }
    public String resultCount() { return textOf(RESULT_COUNT); }
    public void openFirstResult() { click(FIRST_RESULT); }
}
